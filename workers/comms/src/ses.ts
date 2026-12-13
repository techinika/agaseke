import type { Env } from "./types";

const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? textEncoder.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return bytesToHex(new Uint8Array(digest));
}

async function signHmac(rawKey: Uint8Array, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    rawKey as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, textEncoder.encode(data));
  return new Uint8Array(signature);
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  return signHmac(textEncoder.encode(secret), data);
}

/**
 * AWS Signature Version 4 core — generic over method/host/uri/headers so it
 * can be validated against AWS's documented test vectors. Pure Web Crypto.
 */
export async function signV4Core(params: {
  method: string;
  uri: string;
  canonicalQuery: string;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  amzDate?: string;
}): Promise<{ authorization: string; amzDate: string }> {
  const {
    method,
    uri,
    canonicalQuery,
    headers,
    payloadHash,
    region,
    service,
    accessKeyId,
    secretAccessKey,
    amzDate: providedAmzDate,
  } = params;

  const amzDate = providedAmzDate ?? new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);

  const headerNames = Object.keys(headers)
    .map((name) => name.toLowerCase())
    .sort();
  const canonicalHeaders =
    headerNames.map((name) => `${name}:${headers[name].trim()}`).join("\n") + "\n";
  const signedHeaders = headerNames.join(";");

  const canonicalRequest = [
    method,
    uri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = await hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await signHmac(kDate, region);
  const kService = await signHmac(kRegion, service);
  const kSigning = await signHmac(kService, "aws4_request");

  const signature = bytesToHex(await signHmac(kSigning, stringToSign));
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return { authorization, amzDate };
}

/**
 * AWS Signature Version 4 signing for the SES v2 outbound-emails endpoint.
 * Pure Web Crypto + fetch — no AWS SDK dependency.
 */
async function signV4(params: {
  payload: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}): Promise<{ authorization: string; amzDate: string; payloadHash: string }> {
  const { payload, region, accessKeyId, secretAccessKey } = params;
  const service = "ses";
  const host = `email.${region}.amazonaws.com`;
  const uri = "/v2/email/outbound-emails";
  const payloadHash = await sha256Hex(payload);
  const amzDateNow = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");

  const { authorization, amzDate } = await signV4Core({
    method: "POST",
    uri,
    canonicalQuery: "",
    headers: {
      "content-type": "application/json",
      host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDateNow,
    },
    payloadHash,
    region,
    service,
    accessKeyId,
    secretAccessKey,
  });

  return { authorization, amzDate, payloadHash };
}

export const ALLOWED_CREATOR_SENDER_DOMAINS = [
  "mail.agaseke.me",
] as const;

export type CreatorSenderDomain = (typeof ALLOWED_CREATOR_SENDER_DOMAINS)[number];

export function sanitizeDisplayName(raw: string | undefined | null, fallback = "Agaseke"): string {
  const cleaned = String(raw || "")
    .replace(/[\r\n\0\t<>"]/g, " ")
    .replace(/\\/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 78);
  return cleaned || fallback;
}

export function normalizeCreatorHandleForEmail(rawHandle: unknown): string | null {
  if (typeof rawHandle !== "string") return null;
  const cleaned = rawHandle.trim().replace(/^@+/, "").toLowerCase();
  if (!cleaned || cleaned.includes("..")) return null;
  if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(cleaned)) return null;
  return cleaned;
}

export function buildCreatorSenderAddress(params: {
  displayName?: string | null;
  handle?: unknown;
  domain: CreatorSenderDomain;
  fallbackFrom?: string;
}): string | undefined {
  if (!ALLOWED_CREATOR_SENDER_DOMAINS.includes(params.domain)) {
    return params.fallbackFrom;
  }
  const cleanHandle = normalizeCreatorHandleForEmail(params.handle);
  if (!cleanHandle) {
    return params.fallbackFrom;
  }
  const safeName = sanitizeDisplayName(params.displayName, cleanHandle);
  return `${safeName} <${cleanHandle}@${params.domain}>`;
}

export interface SesEmailInput {
  to: string[];
  cc?: string[];
  bcc?: string[];
  from?: string;
  replyTo?: string[];
  subject: string;
  html: string;
  text: string;
}

export type SesErrorStage = "config" | "auth" | "ses" | "network";

export class SesError extends Error {
  readonly httpStatus: number;
  readonly awsCode: string;
  readonly stage: SesErrorStage;
  readonly hint: string | null;

  constructor(params: {
    message: string;
    httpStatus: number;
    awsCode: string;
    stage: SesErrorStage;
    hint?: string | null;
  }) {
    super(params.message);
    this.name = "SesError";
    this.httpStatus = params.httpStatus;
    this.awsCode = params.awsCode;
    this.stage = params.stage;
    this.hint = params.hint ?? null;
  }
}

export function deriveSesHint(awsCode: string, message: string, region: string, fromEmail: string): string | null {
  const codeLower = awsCode.toLowerCase();
  const msgLower = message.toLowerCase();

  if (codeLower.includes("invalidclienttokenid") || codeLower.includes("unrecognizedclient")) {
    return "AWS_ACCESS_KEY_ID was rejected by AWS. Verify the key in Cloudflare Worker secrets for agaseke-comms.";
  }
  if (codeLower.includes("signaturedoesnotmatch")) {
    return `AWS_SECRET_ACCESS_KEY or AWS_REGION (${region}) failed SigV4 verification. Re-check AWS_SECRET_ACCESS_KEY.`;
  }
  if (codeLower.includes("expiredtoken")) {
    return "Temporary AWS STS credentials expired. Use permanent IAM access keys in Cloudflare Worker secrets.";
  }
  if (codeLower.includes("accountspaused") || codeLower.includes("accountsendingpaused")) {
    return "Amazon SES sending is paused on this AWS account. Check AWS SES Account Dashboard.";
  }
  if (codeLower.includes("mailfromdomainnotverified")) {
    return `Custom MAIL FROM domain for ${fromEmail || "FROM_EMAIL"} is not verified in SES (${region}).`;
  }
  if (codeLower.includes("messagerejected") || msgLower.includes("not verified")) {
    if (msgLower.includes("sandbox") || msgLower.includes("verified")) {
      return `SES rejected an unverified address (${fromEmail || "sender"} or recipient). Confirm domain verification in ${region} and check whether SES is still in Sandbox mode.`;
    }
    return `SES rejected the message (${awsCode}). Verify sender domain and recipient formatting.`;
  }
  if (codeLower.includes("accessdenied")) {
    return "IAM credentials are valid, but the IAM policy is missing required Amazon SES v2 permissions.";
  }
  if (codeLower.includes("limitexceeded") || codeLower.includes("throttling")) {
    return "Amazon SES daily sending quota or per-second rate limit was reached.";
  }
  if (codeLower.includes("badrequest") || codeLower.includes("validation")) {
    return `Check FROM_EMAIL (${fromEmail || "missing"}) and recipient address syntax.`;
  }
  return null;
}

export function parseSesErrorResponse(params: {
  status: number;
  bodyText: string;
  errTypeHeader?: string | null;
  region: string;
  fromEmail: string;
}): { awsCode: string; detail: string; stage: SesErrorStage; hint: string | null } {
  const { status, bodyText, errTypeHeader, region, fromEmail } = params;
  let awsCode = (errTypeHeader || "").split(":")[0].trim();
  let detail = bodyText.trim();

  try {
    const parsed = JSON.parse(bodyText) as {
      message?: string;
      Message?: string;
      code?: string;
      Code?: string;
      __type?: string;
    };
    if (!awsCode) {
      awsCode = (parsed.code || parsed.Code || parsed.__type || "").split("#").pop()?.trim() || "";
    }
    detail = parsed.message || parsed.Message || detail;
  } catch {
    // Plain-text or XML error body fallback
    const codeMatch = bodyText.match(/<Code>([^<]+)<\/Code>/i);
    const msgMatch = bodyText.match(/<Message>([^<]+)<\/Message>/i);
    if (!awsCode && codeMatch?.[1]) awsCode = codeMatch[1].trim();
    if (msgMatch?.[1]) detail = msgMatch[1].trim();
  }

  if (!awsCode) {
    awsCode = status === 401 || status === 403 ? "Unauthorized" : `Http${status}`;
  }

  const sanitizedDetail = detail.replace(/\s+/g, " ").trim().slice(0, 400);
  const codeLower = awsCode.toLowerCase();
  const stage: SesErrorStage =
    codeLower.includes("invalidclienttokenid") ||
    codeLower.includes("signaturedoesnotmatch") ||
    codeLower.includes("unrecognizedclient") ||
    codeLower.includes("expiredtoken") ||
    codeLower.includes("accessdenied")
      ? "auth"
      : "ses";

  const hint = deriveSesHint(awsCode, sanitizedDetail, region, fromEmail);
  return {
    awsCode,
    detail: sanitizedDetail || `HTTP ${status}`,
    stage,
    hint,
  };
}

export function isTransientSesError(err: unknown): boolean {
  if (!(err instanceof SesError)) return false;
  const code = err.awsCode.toLowerCase();
  const msg = err.message.toLowerCase();
  if (
    code.includes("daily") ||
    code.includes("quota") ||
    code.includes("accountspaused") ||
    code.includes("accountsendingpaused") ||
    msg.includes("daily") ||
    msg.includes("maximum sending limit")
  ) {
    return false;
  }
  if (err.stage === "network") return true;
  if (err.httpStatus === 429 || err.httpStatus >= 500) return true;
  return (
    code.includes("throttling") ||
    code.includes("toomanyrequests") ||
    code.includes("serviceunavailable") ||
    code.includes("internalfailure")
  );
}

export function isSystemicSesError(err: unknown): boolean {
  if (!(err instanceof SesError)) return false;
  if (err.stage === "config" || err.stage === "auth") return true;
  const code = err.awsCode.toLowerCase();
  const msg = err.message.toLowerCase();
  return (
    code.includes("accountspaused") ||
    code.includes("accountsendingpaused") ||
    code.includes("mailfromdomainnotverified") ||
    code.includes("daily") ||
    code.includes("quota") ||
    msg.includes("daily") ||
    msg.includes("sending is paused")
  );
}

async function sendSesEmailOnce(params: {
  payload: string;
  region: string;
  fromEmailEnv: string;
  accessKeyId: string;
  secretAccessKey: string;
}): Promise<string> {
  const { payload, region, fromEmailEnv, accessKeyId, secretAccessKey } = params;
  const { authorization, amzDate, payloadHash } = await signV4({
    payload,
    region,
    accessKeyId,
    secretAccessKey,
  });

  const host = `email.${region}.amazonaws.com`;
  let res: Response;
  try {
    res = await fetch(`https://${host}/v2/email/outbound-emails`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
        Authorization: authorization,
      },
      body: payload,
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Network failure calling Amazon SES";
    throw new SesError({
      message: `Network error reaching SES (${region}): ${msg}`,
      httpStatus: 502,
      awsCode: "NetworkError",
      stage: "network",
      hint: `Verify AWS_REGION (${region}) is valid and reachable from Cloudflare Workers.`,
    });
  }

  if (!res.ok) {
    const errText = await res.text();
    const parsed = parseSesErrorResponse({
      status: res.status,
      bodyText: errText,
      errTypeHeader: res.headers.get("x-amzn-errortype"),
      region,
      fromEmail: fromEmailEnv,
    });
    console.error(
      `SES api error: status=${res.status}, code=${parsed.awsCode}, body=${errText.slice(0, 2000)}`,
    );
    throw new SesError({
      message: `SES error (${res.status}) [${parsed.awsCode}]: ${parsed.detail}`,
      httpStatus: res.status,
      awsCode: parsed.awsCode,
      stage: parsed.stage,
      hint: parsed.hint,
    });
  }

  const data = (await res.json()) as { MessageId: string };
  return data.MessageId;
}

/**
 * Send one email via Amazon SES v2 (SendEmail). Retries transient throttling/network
 * failures with bounded backoff. Returns the SES MessageId.
 */
export async function sendSesEmail(env: Env, input: SesEmailInput): Promise<string> {
  const region = (env.AWS_REGION || "eu-north-1").trim();
  const fromEmailEnv = (env.FROM_EMAIL || "").trim();
  const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim() || "";
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim() || "";

  if (!accessKeyId || !secretAccessKey) {
    throw new SesError({
      message: "AWS SES credentials are not configured (missing AWS_ACCESS_KEY_ID or AWS_SECRET_ACCESS_KEY)",
      httpStatus: 500,
      awsCode: "MissingCredentials",
      stage: "config",
      hint: "Add AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY secrets to the agaseke-comms Cloudflare Worker.",
    });
  }

  if (!fromEmailEnv || !fromEmailEnv.includes("@")) {
    throw new SesError({
      message: `FROM_EMAIL is missing or invalid ("${fromEmailEnv || "empty"}")`,
      httpStatus: 500,
      awsCode: "InvalidFromEmail",
      stage: "config",
      hint: "Set FROM_EMAIL (e.g. no-reply@mail.agaseke.me) in agaseke-comms worker variables.",
    });
  }

  const { to, cc = [], bcc = [], from, replyTo = [], subject, html, text } = input;
  const safeDefaultFrom = `${sanitizeDisplayName(env.FROM_NAME, "Agaseke")} <${fromEmailEnv}>`;
  const fromEmailAddress =
    from && !/[\r\n\0]/.test(from) && from.includes("@") ? from : safeDefaultFrom;

  const payload = JSON.stringify({
    FromEmailAddress: fromEmailAddress,
    Destination: {
      ToAddresses: to,
      ...(cc.length > 0 ? { CcAddresses: cc } : {}),
      ...(bcc.length > 0 ? { BccAddresses: bcc } : {}),
    },
    ...(replyTo.length > 0 ? { ReplyToAddresses: replyTo } : {}),
    Content: {
      Simple: {
        Subject: { Data: subject },
        Body: {
          Html: { Data: html },
          Text: { Data: text },
        },
      },
    },
  });

  const maxRetries = 2;
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await sendSesEmailOnce({
        payload,
        region,
        fromEmailEnv,
        accessKeyId,
        secretAccessKey,
      });
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries && isTransientSesError(err)) {
        const delayMs = 250 * 2 ** attempt + Math.floor(Math.random() * 120);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

export interface SesHealthCheck {
  ok: boolean;
  status: "ok" | "warning" | "error";
  stage: SesErrorStage | null;
  region: string;
  fromEmail: string | null;
  httpStatus: number | null;
  awsCode: string | null;
  sendingEnabled: boolean | null;
  productionAccessEnabled: boolean | null;
  enforcementStatus: string | null;
  max24HourSend: number | null;
  sentLast24Hours: number | null;
  maxSendRate: number | null;
  identityDomain: string | null;
  identityVerified: boolean | null;
  identityStatus: string | null;
  latencyMs: number;
  error: string | null;
  hint: string | null;
}

async function signedSesGet(params: {
  region: string;
  uri: string;
  accessKeyId: string;
  secretAccessKey: string;
}): Promise<Response> {
  const { region, uri, accessKeyId, secretAccessKey } = params;
  const host = `email.${region}.amazonaws.com`;
  const payloadHash = await sha256Hex("");
  const amzDateNow = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");

  const { authorization, amzDate } = await signV4Core({
    method: "GET",
    uri,
    canonicalQuery: "",
    headers: {
      host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDateNow,
    },
    payloadHash,
    region,
    service: "ses",
    accessKeyId,
    secretAccessKey,
  });

  return fetch(`https://${host}${uri}`, {
    method: "GET",
    headers: {
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: authorization,
    },
    signal: AbortSignal.timeout(5000),
  });
}

export async function checkSesHealth(env: Env): Promise<SesHealthCheck> {
  const startedAt = Date.now();
  const region = (env.AWS_REGION || "eu-north-1").trim();
  const fromEmail = (env.FROM_EMAIL || "").trim() || null;
  const accessKeyId = (env.AWS_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (env.AWS_SECRET_ACCESS_KEY || "").trim();
  const identityDomain =
    fromEmail && fromEmail.includes("@") ? fromEmail.split("@")[1]?.trim() || null : null;

  if (!accessKeyId || !secretAccessKey) {
    return {
      ok: false,
      status: "error",
      stage: "config",
      region,
      fromEmail,
      httpStatus: null,
      awsCode: "MissingCredentials",
      sendingEnabled: null,
      productionAccessEnabled: null,
      enforcementStatus: null,
      max24HourSend: null,
      sentLast24Hours: null,
      maxSendRate: null,
      identityDomain,
      identityVerified: null,
      identityStatus: null,
      latencyMs: Date.now() - startedAt,
      error: "Missing AWS_ACCESS_KEY_ID or AWS_SECRET_ACCESS_KEY in worker secrets.",
      hint: "Set both AWS SES secrets in Cloudflare Worker settings for agaseke-comms.",
    };
  }

  try {
    const accountRes = await signedSesGet({
      region,
      uri: "/v2/email/account",
      accessKeyId,
      secretAccessKey,
    });

    if (!accountRes.ok) {
      const errText = await accountRes.text();
      const parsed = parseSesErrorResponse({
        status: accountRes.status,
        bodyText: errText,
        errTypeHeader: accountRes.headers.get("x-amzn-errortype"),
        region,
        fromEmail: fromEmail || "",
      });

      if (parsed.awsCode.toLowerCase().includes("accessdenied")) {
        return {
          ok: true,
          status: "warning",
          stage: "auth",
          region,
          fromEmail,
          httpStatus: accountRes.status,
          awsCode: parsed.awsCode,
          sendingEnabled: null,
          productionAccessEnabled: null,
          enforcementStatus: null,
          max24HourSend: null,
          sentLast24Hours: null,
          maxSendRate: null,
          identityDomain,
          identityVerified: null,
          identityStatus: "Unchecked (IAM missing ses:GetAccount)",
          latencyMs: Date.now() - startedAt,
          error:
            "AWS keys signed validly, but IAM user lacks ses:GetAccount read permission to inspect sandbox/quota.",
          hint: "Send a test email below to verify live delivery, or grant ses:GetAccount and ses:GetEmailIdentity.",
        };
      }

      return {
        ok: false,
        status: "error",
        stage: parsed.stage,
        region,
        fromEmail,
        httpStatus: accountRes.status,
        awsCode: parsed.awsCode,
        sendingEnabled: null,
        productionAccessEnabled: null,
        enforcementStatus: null,
        max24HourSend: null,
        sentLast24Hours: null,
        maxSendRate: null,
        identityDomain,
        identityVerified: null,
        identityStatus: null,
        latencyMs: Date.now() - startedAt,
        error: `SES (${accountRes.status}) [${parsed.awsCode}]: ${parsed.detail}`,
        hint: parsed.hint,
      };
    }

    const accountJson = (await accountRes.json()) as {
      SendingEnabled?: boolean;
      ProductionAccessEnabled?: boolean;
      EnforcementStatus?: string;
      SendQuota?: {
        Max24HourSend?: number;
        SentLast24Hours?: number;
        MaxSendRate?: number;
      };
    };

    let identityVerified: boolean | null = null;
    let identityStatus: string | null = null;
    let identityWarning: string | null = null;

    if (identityDomain && /^[a-z0-9.-]+$/i.test(identityDomain)) {
      try {
        const idRes = await signedSesGet({
          region,
          uri: `/v2/email/identities/${identityDomain}`,
          accessKeyId,
          secretAccessKey,
        });
        if (idRes.ok) {
          const idJson = (await idRes.json()) as {
            VerifiedForSendingStatus?: boolean;
            VerificationStatus?: string;
            DkimAttributes?: { Status?: string };
          };
          identityVerified = Boolean(idJson.VerifiedForSendingStatus);
          const dkim = idJson.DkimAttributes?.Status;
          identityStatus = idJson.VerifiedForSendingStatus
            ? `Verified${dkim ? ` (DKIM: ${dkim})` : ""}`
            : `Not verified (${idJson.VerificationStatus || dkim || "PENDING"})`;
          if (!idJson.VerifiedForSendingStatus) {
            identityWarning = `Sender domain ${identityDomain} is not verified in SES (${region}).`;
          }
        } else if (idRes.status === 404) {
          identityVerified = false;
          identityStatus = `Identity ${identityDomain} not found in ${region}`;
          identityWarning = `Domain ${identityDomain} is not registered in Amazon SES (${region}).`;
        } else {
          identityStatus = `Could not inspect identity (HTTP ${idRes.status})`;
        }
      } catch {
        identityStatus = "Identity lookup timed out";
      }
    }

    const sendingEnabled =
      typeof accountJson.SendingEnabled === "boolean" ? accountJson.SendingEnabled : null;
    const productionAccessEnabled =
      typeof accountJson.ProductionAccessEnabled === "boolean"
        ? accountJson.ProductionAccessEnabled
        : null;

    const ok = sendingEnabled !== false && identityVerified !== false;
    const status: "ok" | "warning" | "error" =
      sendingEnabled === false || identityVerified === false
        ? "error"
        : productionAccessEnabled === false
          ? "warning"
          : "ok";

    const hint =
      identityWarning ||
      (sendingEnabled === false
        ? "SES SendingEnabled is false for this account."
        : productionAccessEnabled === false
          ? "AWS SES is currently in Sandbox mode: only verified recipient emails can receive messages."
          : null);

    return {
      ok,
      status,
      stage: ok ? null : "ses",
      region,
      fromEmail,
      httpStatus: accountRes.status,
      awsCode: null,
      sendingEnabled,
      productionAccessEnabled,
      enforcementStatus: accountJson.EnforcementStatus || null,
      max24HourSend:
        typeof accountJson.SendQuota?.Max24HourSend === "number"
          ? accountJson.SendQuota.Max24HourSend
          : null,
      sentLast24Hours:
        typeof accountJson.SendQuota?.SentLast24Hours === "number"
          ? accountJson.SendQuota.SentLast24Hours
          : null,
      maxSendRate:
        typeof accountJson.SendQuota?.MaxSendRate === "number"
          ? accountJson.SendQuota.MaxSendRate
          : null,
      identityDomain,
      identityVerified,
      identityStatus,
      latencyMs: Date.now() - startedAt,
      error: identityWarning || (sendingEnabled === false ? "SES account sending is disabled." : null),
      hint,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "Failed to connect to AWS SES";
    return {
      ok: false,
      status: "error",
      stage: "network",
      region,
      fromEmail,
      httpStatus: null,
      awsCode: "NetworkError",
      sendingEnabled: null,
      productionAccessEnabled: null,
      enforcementStatus: null,
      max24HourSend: null,
      sentLast24Hours: null,
      maxSendRate: null,
      identityDomain,
      identityVerified: null,
      identityStatus: null,
      latencyMs: Date.now() - startedAt,
      error: rawMsg.slice(0, 300),
      hint: `Check AWS_REGION (${region}) and outbound network connectivity.`,
    };
  }
}