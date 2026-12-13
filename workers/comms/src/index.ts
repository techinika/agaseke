import { requireAuth } from "./auth";
import { corsHeaders } from "./cors";
import { handleHealthRequest } from "./health";
import type { Env, CommsRequest, CommsResponse, EmailQueueMessage, EmailService, EmailPurpose } from "./types";
import { getService } from "./services";
import { renderEmailHtml, renderEmailText } from "./template";
import { firestorePost } from "./firestore";
import { checkRateLimit } from "./rateLimit";
import { isSystemicSesError, isTransientSesError, sendSesEmail } from "./ses";
import { deferAudit, drainPending, flushPending } from "./audit";
import { logEmailSend } from "./logger";
import type { MessageBatch, ExecutionContext, ScheduledController } from "@cloudflare/workers-types";
import { sendBookingReminders } from "./services/bookingReminder";
import { timingSafeEqualString, verifyAwsSnsSignature } from "./snsVerify";
import { escapeHtml, stripHeaderNewlines } from "./services/sanitize";
import { fetchCreatorEmail, fetchCreatorRecord, isAdminUser } from "./services/helpers";
import { classifyCommsError } from "./diagnostics";

function getClientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
}

function isRateLimited(
  request: Request,
  maxRequests = 30,
  windowMs = 60000,
  origin?: string | null,
): Response | null {
  const ip = getClientIp(request);
  const path = new URL(request.url).pathname;
  const result = checkRateLimit(`${ip}:${path}`, maxRequests, windowMs);
  if (!result.allowed) {
    return new Response(JSON.stringify({ error: "Too many requests" }), {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": String(Math.ceil((result.resetAt - Date.now()) / 1000)),
        ...corsHeaders(origin || null),
      },
    });
  }
  return null;
}

function json(data: unknown, status = 200, origin?: string | null): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      ...corsHeaders(origin || null),
    },
  });
}

function badRequest(message: string, origin?: string | null): Response {
  return json({ error: message }, 400, origin);
}

function toArray(v: string | string[] | undefined | null): string[] {
  if (!v) return [];
  return (Array.isArray(v) ? v : [v]).filter(Boolean);
}

const QUEUE_CHUNK_SIZE = 20;
const QUEUE_SEND_BATCH_LIMIT = 100;
const INLINE_BATCH_SIZE = 25;
const SEND_CONCURRENCY = 4;
const EMAIL_SYNTAX_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function dedupeEmails(emails: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of emails) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

const BULK_PURPOSES = new Set(["broadcast", "message_digest", "content_new"]);

const ADMIN_ONLY_PURPOSES = new Set<EmailPurpose>([
  "verification_feedback",
  "payout_processed",
  "test_email",
]);

const SERVER_ONLY_PURPOSES = new Set<EmailPurpose>([
  "welcome_creator",
  "profile_live",
  "verification_request",
  "booking_request",
  "message_digest",
  "store_order",
  "support_thank_you",
  "content_comment",
  "content_likes_milestone",
  "booking_reminder",
  "subscription_renewal_reminder",
]);

const CREATOR_OWNED_PURPOSES = new Set<EmailPurpose>([
  "content_new",
  "gathering_created",
  "gathering_checkin",
  "gathering_declined",
  "gathering_undo",
  "booking_response",
  "booking_cancelled",
  "store_status",
  "withdrawal_request",
]);

const SUPPORTER_TO_CREATOR_PURPOSES = new Set<EmailPurpose>([
  "gathering_rsvp",
  "message_new",
  "support_received",
]);

async function authorizeCommsRequest(
  env: Env,
  auth: { uid: string; email: string | null; isAdmin: boolean },
  req: Partial<CommsRequest>,
  origin: string | null,
): Promise<{ req: CommsRequest; isAdmin: boolean } | Response> {
  const purpose = req.purpose as EmailPurpose;
  const service = getService(purpose);
  if (!service) {
    return badRequest(`Unknown purpose: ${String(req.purpose)}`, origin);
  }

  const rawData =
    req.data && typeof req.data === "object" && !Array.isArray(req.data)
      ? { ...req.data }
      : null;
  if (!rawData) {
    return badRequest("Missing required fields: purpose, data", origin);
  }

  // Strip internal trust marker from any external payload first
  delete rawData.__trustedInternal;

  if (auth.uid === "internal") {
    rawData.__trustedInternal = true;
    return {
      req: {
        purpose,
        to: req.to || "",
        cc: req.cc,
        bcc: req.bcc,
        data: rawData,
      },
      isAdmin: true,
    };
  }

  const isAdmin = auth.isAdmin || (await isAdminUser(auth.uid, env));

  // Platform-wide broadcasts require admin privileges; creator broadcasts require creator ownership
  const requestedHandle =
    typeof rawData.creatorHandle === "string"
      ? rawData.creatorHandle.trim().replace(/^@+/, "")
      : "";

  if (ADMIN_ONLY_PURPOSES.has(purpose) || (purpose === "broadcast" && !requestedHandle)) {
    if (!isAdmin) {
      return json({ error: "Insufficient permissions" }, 403, origin);
    }
    return {
      req: {
        purpose,
        to: req.to || "",
        cc: req.cc,
        bcc: req.bcc,
        data: rawData,
      },
      isAdmin,
    };
  }

  if (SERVER_ONLY_PURPOSES.has(purpose)) {
    if (!isAdmin) {
      return json({ error: "Insufficient permissions" }, 403, origin);
    }
    return {
      req: {
        purpose,
        to: req.to || "",
        cc: req.cc,
        bcc: req.bcc,
        data: rawData,
      },
      isAdmin,
    };
  }

  // Non-admin user requests must never override cc/bcc lists
  const sanitizedReq: CommsRequest = {
    purpose,
    to: req.to || "",
    data: rawData,
  };

  if (purpose === "welcome_user") {
    const requestedEmail =
      typeof rawData.email === "string" ? rawData.email.trim().toLowerCase() : "";
    if (!auth.email || !requestedEmail || requestedEmail !== auth.email.trim().toLowerCase()) {
      return json({ error: "Insufficient permissions" }, 403, origin);
    }
    return { req: sanitizedReq, isAdmin };
  }

  if (CREATOR_OWNED_PURPOSES.has(purpose) || (purpose === "broadcast" && requestedHandle)) {
    if (isAdmin) {
      return { req: sanitizedReq, isAdmin };
    }

    const requestedCreatorId =
      typeof rawData.creatorId === "string" ? rawData.creatorId.trim() : "";

    let creatorRecord = requestedHandle
      ? await fetchCreatorRecord(env, { creatorHandle: requestedHandle })
      : null;

    if (!creatorRecord) {
      creatorRecord = await fetchCreatorRecord(env, { creatorUid: auth.uid });
    }

    if (!creatorRecord || creatorRecord.uid !== auth.uid) {
      return json({ error: "Insufficient permissions" }, 403, origin);
    }

    if (
      requestedCreatorId &&
      requestedCreatorId !== auth.uid &&
      requestedCreatorId !== creatorRecord.handle
    ) {
      return json({ error: "Insufficient permissions" }, 403, origin);
    }

    if (!requestedHandle && creatorRecord.handle) {
      rawData.creatorHandle = creatorRecord.handle;
    }

    if (purpose === "withdrawal_request") {
      rawData.creatorEmail = auth.email || creatorRecord.email || "";
    }

    return { req: sanitizedReq, isAdmin };
  }

  if (SUPPORTER_TO_CREATOR_PURPOSES.has(purpose)) {
    const requestedUid =
      typeof rawData.creatorUid === "string"
        ? rawData.creatorUid.trim()
        : typeof rawData.creatorId === "string"
          ? rawData.creatorId.trim()
          : "";

    let creatorRecord = requestedHandle
      ? await fetchCreatorRecord(env, { creatorHandle: requestedHandle })
      : null;

    if (!creatorRecord && requestedUid) {
      creatorRecord = await fetchCreatorRecord(env, {
        creatorHandle: requestedUid,
        creatorUid: requestedUid,
      });
    }

    if (!creatorRecord || !creatorRecord.uid) {
      return json({ error: "Creator not found" }, 404, origin);
    }

    const canonicalEmail = await fetchCreatorEmail(
      creatorRecord.uid,
      env,
      creatorRecord.handle,
    );
    if (!canonicalEmail) {
      return json({ error: "Creator contact unavailable" }, 404, origin);
    }

    rawData.creatorUid = creatorRecord.uid;
    rawData.creatorHandle = creatorRecord.handle;
    rawData.creatorEmail = canonicalEmail;
    return { req: sanitizedReq, isAdmin };
  }

  return json({ error: "Insufficient permissions" }, 403, origin);
}

function chunk<T>(arr: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < arr.length; i += size) result.push(arr.slice(i, i + size));
  return result;
}

async function sendSesBatch(
  items: { email: string; name: string; subject: string; html: string; text: string }[],
  purpose: string,
  env: Env,
  from: string,
  uid: string,
): Promise<{
  sentCount: number;
  lastId?: string;
  transientFailedEmails: string[];
  permanentFailureCount: number;
  firstError?: unknown;
}> {
  let sentCount = 0;
  let lastId: string | undefined;
  let index = 0;
  let systemicError: unknown = null;
  let firstError: unknown = null;
  let permanentFailureCount = 0;
  const transientFailedEmails: string[] = [];

  const archive = (fields: Record<string, unknown>): void => {
    deferAudit(firestorePost(env, "sentEmails", { fields }));
  };

  async function worker(): Promise<void> {
    while (index < items.length && !systemicError) {
      const item = items[index++];
      const now = new Date().toISOString();

      if (!EMAIL_SYNTAX_RE.test(item.email)) {
        const syntaxErr = new Error(`Invalid recipient email format: ${item.email}`);
        if (!firstError) firstError = syntaxErr;
        permanentFailureCount += 1;
        archive({
          email: { stringValue: item.email },
          status: { stringValue: "failed" },
          from: { stringValue: from },
          purpose: { stringValue: purpose },
          subject: { stringValue: item.subject },
          recipientName: { stringValue: item.name },
          error: { stringValue: syntaxErr.message.slice(0, 2000) },
          sentAt: { timestampValue: now },
        });
        continue;
      }

      try {
        const messageId = await sendSesEmail(env, {
          to: [item.email],
          from,
          subject: item.subject,
          html: item.html,
          text: item.text,
        });
        sentCount += 1;
        lastId = messageId;

        archive({
          email: { stringValue: item.email },
          status: { stringValue: "sent" },
          from: { stringValue: from },
          messageId: { stringValue: messageId },
          purpose: { stringValue: purpose },
          subject: { stringValue: item.subject },
          recipientName: { stringValue: item.name },
          sentAt: { timestampValue: now },
        });
      } catch (err) {
        if (!firstError) firstError = err;
        if (isSystemicSesError(err)) {
          systemicError = err;
        } else if (isTransientSesError(err)) {
          transientFailedEmails.push(item.email);
        } else {
          permanentFailureCount += 1;
        }

        archive({
          email: { stringValue: item.email },
          status: { stringValue: "failed" },
          from: { stringValue: from },
          purpose: { stringValue: purpose },
          subject: { stringValue: item.subject },
          recipientName: { stringValue: item.name },
          error: {
            stringValue: (err instanceof Error ? err.message : String(err)).slice(0, 2000),
          },
          sentAt: { timestampValue: now },
        });
        console.error(
          `SES send failed: purpose=${purpose}, email=${item.email}, reason=${
            err instanceof Error ? err.message : String(err)
          }`,
          err,
        );
      }
    }
  }

  const workers: Promise<void>[] = [];
  const poolSize = Math.min(SEND_CONCURRENCY, items.length);
  for (let i = 0; i < poolSize; i++) workers.push(worker());
  await Promise.all(workers);

  if (systemicError) {
    deferAudit(
      logEmailSend(env, {
        purpose: purpose as EmailPurpose,
        recipientCount: items.length,
        recipients: items.map((i) => i.email).join(", "),
        subject: items[0]?.subject ?? "",
        uid,
        error: systemicError instanceof Error ? systemicError.message : String(systemicError),
      }),
    );
    throw systemicError;
  }

  if (sentCount === 0 && permanentFailureCount > 0 && transientFailedEmails.length === 0 && firstError) {
    deferAudit(
      logEmailSend(env, {
        purpose: purpose as EmailPurpose,
        recipientCount: items.length,
        recipients: items.map((i) => i.email).join(", "),
        subject: items[0]?.subject ?? "",
        uid,
        error: firstError instanceof Error ? firstError.message : String(firstError),
      }),
    );
    throw firstError;
  }

  return {
    sentCount,
    lastId,
    transientFailedEmails,
    permanentFailureCount,
    firstError,
  };
}

async function sendEmailBatch(
  allRecipients: string[],
  recipientMeta: Record<string, { name?: string; handle?: string }>,
  service: EmailService,
  enrichedData: Record<string, unknown>,
  env: Env,
  uid = "",
): Promise<{
  lastId?: string;
  count: number;
  sentCount: number;
  from: string;
  transientFailedEmails: string[];
  firstError?: unknown;
}> {
  const dedupedRecipients = dedupeEmails(allRecipients);
  const metaLower: Record<string, { name?: string; handle?: string }> = {};
  for (const [key, val] of Object.entries(recipientMeta)) {
    if (key) metaLower[key.toLowerCase()] = val;
  }

  const appUrl = env.APP_URL || "https://agaseke.me";
  const resolvedSender = service.resolveSender
    ? await service.resolveSender(enrichedData, env)
    : undefined;
  const fromName = (env.FROM_NAME || "").trim() || "Agaseke";
  const fromEmail = (env.FROM_EMAIL || "").trim();
  const from = resolvedSender || `${fromName} <${fromEmail}>`;

  const templateData = await service.buildTemplateData(enrichedData, env);
  const subject = service.buildSubject(enrichedData);
  const creatorHandle = ((enrichedData as Record<string, unknown>).creatorHandle as string) || "";

  const rawHtml = renderEmailHtml(templateData, appUrl, env.ASSETS_URL || appUrl);
  const rawText = renderEmailText(templateData.body, appUrl, {
    whiteLabel: templateData.whiteLabel,
    footerNote: templateData.footerNote,
  });
  const rawSubject = stripHeaderNewlines(subject);

  let sentCount = 0;
  let lastId: string | undefined;
  let firstError: unknown;
  const allTransientFailed: string[] = [];
  const purpose = enrichedData.purpose as string;

  const items = dedupedRecipients.map((email) => {
    const info = recipientMeta[email] ?? metaLower[email.toLowerCase()] ?? {};
    const name = info.name || email.split("@")[0] || "there";
    const handle = info.handle || creatorHandle;
    const safeHtmlName = escapeHtml(name);
    const safeHtmlHandle = escapeHtml(handle);

    return {
      email,
      name,
      subject: stripHeaderNewlines(
        rawSubject.replace(/\[NAME\]/g, name).replace(/\[HANDLE\]/g, handle),
      ),
      html: rawHtml.replace(/\[NAME\]/g, safeHtmlName).replace(/\[HANDLE\]/g, safeHtmlHandle),
      text: rawText.replace(/\[NAME\]/g, name).replace(/\[HANDLE\]/g, handle),
    };
  });

  for (const batchChunk of chunk(items, INLINE_BATCH_SIZE)) {
    const chunkRes = await sendSesBatch(
      batchChunk,
      purpose,
      env,
      from,
      uid,
    );
    sentCount += chunkRes.sentCount;
    lastId = chunkRes.lastId ?? lastId;
    if (!firstError && chunkRes.firstError) firstError = chunkRes.firstError;
    if (chunkRes.transientFailedEmails.length > 0) {
      allTransientFailed.push(...chunkRes.transientFailedEmails);
    }

    console.info(
      `Batch sent: purpose=${purpose}, batch=${chunkRes.sentCount}, sent=${sentCount}/${dedupedRecipients.length}`,
    );
  }

  deferAudit(
    logEmailSend(env, {
      purpose: purpose as EmailPurpose,
      recipientCount: dedupedRecipients.length,
      recipients: dedupedRecipients.join(", "),
      subject: rawSubject,
      uid,
      messageId: lastId,
      ...(firstError && sentCount < dedupedRecipients.length
        ? {
            error: `Partial/failed (${sentCount}/${dedupedRecipients.length} sent): ${
              firstError instanceof Error ? firstError.message : String(firstError)
            }`,
          }
        : {}),
    }),
  );

  return {
    lastId,
    count: dedupedRecipients.length,
    sentCount,
    from,
    transientFailedEmails: allTransientFailed,
    firstError,
  };
}

function buildQueueMetaSubset(
  emails: string[],
  meta: Record<string, { name?: string; handle?: string }>,
): Record<string, { name?: string; handle?: string }> {
  const subset: Record<string, { name?: string; handle?: string }> = {};
  const metaLower: Record<string, { name?: string; handle?: string }> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (k) metaLower[k.toLowerCase()] = v;
  }
  for (const email of emails) {
    const info = meta[email] ?? metaLower[email.toLowerCase()];
    if (info) subset[email] = info;
  }
  return subset;
}

async function enqueueEmailChunks(
  queue: Env["AGASEKE_EMAIL_QUEUE"],
  purpose: EmailQueueMessage["purpose"],
  recipients: string[],
  rawData: Record<string, unknown>,
  meta: Record<string, { name?: string; handle?: string }>,
  retryHop = 0,
): Promise<number> {
  const queueData = { ...rawData };
  delete queueData.recipients;
  delete queueData.recipientIds;

  const recipientChunks = chunk(recipients, QUEUE_CHUNK_SIZE);
  const messages: EmailQueueMessage[] = recipientChunks.map((toChunk) => ({
    purpose,
    to: toChunk,
    data: queueData,
    recipientMeta: buildQueueMetaSubset(toChunk, meta),
    ...(retryHop > 0 ? { retryHop } : {}),
  }));

  if (typeof queue.sendBatch === "function") {
    for (const messageBatch of chunk(messages, QUEUE_SEND_BATCH_LIMIT)) {
      await queue.sendBatch(messageBatch.map((body) => ({ body })));
    }
  } else {
    for (const msg of messages) {
      await queue.send(msg);
    }
  }

  return messages.length;
}

async function sendEmail(
  req: CommsRequest,
  env: Env,
  auth: { uid: string; email: string | null },
): Promise<CommsResponse> {
  const startedAt = Date.now();
  const service = getService(req.purpose);
  if (!service) throw new Error(`Unknown purpose: ${req.purpose}`);

  const appUrl = env.APP_URL || "https://agaseke.me";
  const enrichedData = { ...req.data, env, appUrl, purpose: req.purpose };

  const [addresses] = await Promise.all([
    service.resolveRecipients(enrichedData, env),
  ]);

  const toArr = dedupeEmails(toArray(addresses.to));
  if (toArr.length === 0) {
    if (req.purpose === "content_new" || req.purpose === "support_thank_you") {
      console.info("[comms] Skipping email send with 0 resolved recipients", {
        purpose: req.purpose,
      });
      return {
        success: true,
        purpose: req.purpose,
        recipientCount: 0,
        queued: false,
      };
    }
    console.error("[comms] No recipients resolved", {
      purpose: req.purpose,
      hasQueue: Boolean(env.AGASEKE_EMAIL_QUEUE),
    });
    throw new Error("No recipients resolved");
  }

  const ccArr = toArray(addresses.cc);
  const bccFromService = toArray(addresses.bcc);
  const reqCc = toArray(req.cc);
  const reqBcc = toArray(req.bcc);

  const allRecipients = dedupeEmails([...toArr, ...ccArr, ...bccFromService, ...reqCc, ...reqBcc]);
  const meta = addresses.recipientMeta ?? {};

  if (BULK_PURPOSES.has(req.purpose) && env.AGASEKE_EMAIL_QUEUE) {
    if (ccArr.length > 0 || bccFromService.length > 0 || reqCc.length > 0 || reqBcc.length > 0) {
      console.warn(`Bulk purpose "${req.purpose}" with cc/bcc delivered inline`);
      const result = await sendEmailBatch(allRecipients, meta, service, enrichedData, env, auth.uid);
      if (result.transientFailedEmails.length > 0 && result.sentCount === 0 && result.firstError) {
        throw result.firstError;
      }
      return {
        success: true,
        messageId: result.lastId,
        purpose: req.purpose,
        recipientCount: result.count,
        queued: false,
      };
    }

    const chunkCount = await enqueueEmailChunks(
      env.AGASEKE_EMAIL_QUEUE,
      req.purpose as EmailQueueMessage["purpose"],
      toArr,
      req.data,
      meta,
    );
    console.info(
      `Broadcast queued: purpose=${req.purpose}, recipients=${toArr.length}, chunks=${chunkCount}`,
    );
    return {
      success: true,
      purpose: req.purpose,
      recipientCount: toArr.length,
      queued: true,
    };
  }

  const result = await sendEmailBatch(allRecipients, meta, service, enrichedData, env, auth.uid);
  if (result.transientFailedEmails.length > 0 && result.sentCount === 0 && result.firstError) {
    throw result.firstError;
  }
  console.info(
    `Email sent: purpose=${req.purpose}, recipients=${result.count}, emailId=${result.lastId}`,
  );

  return {
    success: true,
    messageId: result.lastId,
    purpose: req.purpose,
    recipientCount: result.count,
    queued: false,
    ...(req.purpose === "test_email"
      ? {
          delivery: {
            from: result.from,
            to: allRecipients,
            region: (env.AWS_REGION || "eu-north-1").trim(),
            durationMs: Date.now() - startedAt,
          },
        }
      : {}),
  };
}

async function handleWebhook(request: Request, env: Env): Promise<Response> {
  let payload: Record<string, unknown>;
  try {
    payload = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const url = new URL(request.url);
  const providedSecret =
    request.headers.get("X-Webhook-Secret") || url.searchParams.get("secret") || "";

  let authorized = false;
  if (env.COMMS_WEBHOOK_SECRET && providedSecret) {
    authorized = timingSafeEqualString(providedSecret, env.COMMS_WEBHOOK_SECRET);
  }
  if (!authorized && typeof payload.Signature === "string" && typeof payload.SigningCertURL === "string") {
    authorized = await verifyAwsSnsSignature(payload);
  }

  if (!authorized) {
    return json({ error: "Unauthorized webhook payload" }, 401);
  }

  const type = String(payload.Type || "Notification");
  const messageId = (payload.MessageId as string) || "";

  await firestorePost(env, "emailEvents", {
    fields: {
      type: { stringValue: type },
      messageId: { stringValue: messageId },
      data: { stringValue: JSON.stringify(payload).slice(0, 50_000) },
      receivedAt: { stringValue: new Date().toISOString() },
    },
  }).catch((err: unknown) => {
    console.error("Failed to store webhook event:", err);
  });

  if (type === "SubscriptionConfirmation" || type === "UnsubscribeConfirmation") {
    console.info(
      `SNS ${type} received for ${messageId || "unknown"}; confirm the subscription in the AWS console.`,
    );
  } else if (type === "Notification") {
    console.info(`SNS email event received: messageId=${messageId}`);
  }

  return json({ received: true }, 200);
}

const commsWorker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const origin = request.headers.get("origin");
      const url = new URL(request.url);

      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders(origin) });
      }

      if (
        (url.pathname === "/health" || url.pathname === "/diagnostics") &&
        request.method === "GET"
      ) {
        return handleHealthRequest(request, env, "agaseke-comms");
      }

      if (request.method !== "POST") {
        return json({ error: "Method not allowed. Use POST." }, 405, origin);
      }

      if (url.pathname === "/webhook") {
        const limited = isRateLimited(request, 30, 60000, origin);
        if (limited) return limited;
        return handleWebhook(request, env);
      }

      let callerIsAdmin = false;
      try {
        const limited = isRateLimited(request, 20, 60000, origin);
        if (limited) return limited;
        const internalAuth = request.headers.get("X-Internal-Auth");
        const isInternal = Boolean(
          internalAuth &&
          env.INTERNAL_AUTH_SECRET &&
          timingSafeEqualString(internalAuth, env.INTERNAL_AUTH_SECRET),
        );
        const auth = isInternal
          ? { uid: "internal", email: null, isAdmin: true }
          : await requireAuth(request, env.FIREBASE_API_KEY, env.FIREBASE_PROJECT_ID);
        if (auth instanceof Response) return auth;
        callerIsAdmin = isInternal || auth.isAdmin;

        const body = (await request.json().catch(() => null)) as Partial<CommsRequest> | null;
        if (!body || !body.purpose || !body.data) {
          return badRequest("Missing required fields: purpose, data", origin);
        }

        const authorized = await authorizeCommsRequest(env, auth, body, origin);
        if (authorized instanceof Response) return authorized;
        callerIsAdmin = callerIsAdmin || authorized.isAdmin;

        const result = await sendEmail(authorized.req, env, auth);
        return json(result, 200, origin);
      } catch (err: unknown) {
        console.error("Comms error:", request.method, request.url, err);
        const classified = classifyCommsError(err);
        if (callerIsAdmin) {
          return json(
            {
              error: classified.error,
              code: classified.code,
              stage: classified.stage,
              sesStatus: classified.sesStatus,
              awsCode: classified.awsCode,
              hint: classified.hint,
            },
            classified.httpStatus,
            origin,
          );
        }
        return json(
          {
            error:
              classified.stage === "validation"
                ? classified.error
                : "Unable to process email request",
            ...(classified.stage === "validation" ? { code: classified.code } : {}),
          },
          classified.stage === "validation" ? 400 : 500,
          origin,
        );
      }
    } finally {
      drainPending(ctx);
    }
  },

  async queue(batch: MessageBatch<EmailQueueMessage>, env: Env) {
    for (const message of batch.messages) {
      const job = message.body;
      try {
        const service = getService(job.purpose as CommsRequest["purpose"]);
        if (!service) {
          console.error(`Comms queue: unknown purpose ${job.purpose}`);
          message.ack();
          continue;
        }

        const appUrl = env.APP_URL || "https://agaseke.me";
        const enrichedData = { ...job.data, env, appUrl, purpose: job.purpose };

        const result = await sendEmailBatch(
          job.to,
          job.recipientMeta ?? {},
          service,
          enrichedData,
          env,
        );

        if (result.transientFailedEmails.length > 0) {
          if (result.sentCount === 0) {
            message.retry();
            continue;
          }
          // Re-enqueue only the remaining transient failures so already-sent recipients are never duplicated
          const nextHop = (job.retryHop ?? 0) + 1;
          if (env.AGASEKE_EMAIL_QUEUE && nextHop <= 2) {
            await enqueueEmailChunks(
              env.AGASEKE_EMAIL_QUEUE,
              job.purpose,
              result.transientFailedEmails,
              job.data,
              job.recipientMeta ?? {},
              nextHop,
            );
          }
        }

        message.ack();
        console.info(
          `Queued email processed: purpose=${job.purpose}, sent=${result.sentCount}/${result.count}, emailId=${result.lastId}`,
        );
      } catch (error) {
        console.error(`Comms queue processing error for ${job.purpose}:`, error);
        message.retry();
      }
    }

    await flushPending();
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    try {
      await sendBookingReminders(env);
    } catch (err) {
      console.error("Booking reminder cron error:", err);
    } finally {
      drainPending(ctx);
    }
  },
};

export default commsWorker;
