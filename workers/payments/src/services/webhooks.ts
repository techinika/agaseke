import type { Env, PesapalIPNPayload } from "../types";
import {
  convertFromFields,
  convertToFields,
  firestoreCommit,
  firestoreCreateIfAbsent,
  firestoreDeleteIfExists,
  firestoreDocumentName,
  firestoreGet,
  firestoreQuery,
  firestoreSet,
  firestoreUpdateWithPrecondition,
  type FirestoreCommitResult,
} from "../firestore";
import { logActivity } from "../logger";
import { createNotification, notifyAdmins } from "../adminNotifications";
import { roundCurrencyAmount } from "../money/amount";
import { buildPaymentLedger, isMoneyLedgerEnabled, ledgerMarkerFields } from "../money/ledger";
import {
  processPaymentEvent,
  type PaymentEventStore,
} from "./eventProcessor";
import { normalizePaymentState } from "./stateMachine";
import {
  WebhookError,
  verifyPaypackEvent,
  verifyPaypackSignature,
  verifyPesapalStatus,
} from "./webhookVerify";

function extractDocId(name: string): string {
  const parts = name.split("/");
  return parts[parts.length - 1];
}

function safeEventId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 400);
}

function getCallbackUrl(txType: string, env: Env): string {
  switch (txType) {
    case "store":
      return `${env.STORE_WORKER_URL}/api/store/callback`;
    case "booking":
      return `${env.BOOKINGS_WORKER_URL}/api/bookings/callback`;
    case "community":
      return `${env.COMMUNITY_WORKER_URL}/api/community/callback`;
    case "gathering":
      return "";
    default:
      return `${env.SUPPORT_WORKER_URL}/api/support/callback`;
  }
}

function isConflict(result: FirestoreCommitResult): boolean {
  return (
    result.status === 409 ||
    result.status === 412 ||
    result.status === 404 ||
    result.errorStatus === "ALREADY_EXISTS" ||
    result.errorStatus === "FAILED_PRECONDITION" ||
    result.errorStatus === "NOT_FOUND"
  );
}

function createFirestoreEventStore(env: Env): PaymentEventStore {
  return {
    async recordEventOnce(eventId, data) {
      return firestoreCreateIfAbsent(
        env,
        `webhookEvents/${safeEventId(eventId)}`,
        convertToFields({ eventId, ...data }),
      );
    },

    async deleteEvent(eventId) {
      await firestoreDeleteIfExists(env, `webhookEvents/${safeEventId(eventId)}`);
    },

    async commitSuccess({ docId, updateTime, fields, paymentRef, outboxFields }) {
      const creditId = safeEventId(paymentRef);
      const marker = await firestoreGet(env, `paymentCredits/${creditId}`);

      if (marker) {
        const result = await firestoreUpdateWithPrecondition(
          env,
          `transactions/${docId}`,
          convertToFields(fields),
          updateTime,
        );
        if (result.ok) {
          return { ok: true, alreadyCredited: true, conflict: false };
        }
        return {
          ok: false,
          alreadyCredited: false,
          conflict: isConflict(result),
        };
      }

      const markerWrite = {
        update: {
          name: firestoreDocumentName(env, `paymentCredits/${creditId}`),
          fields: convertToFields({
            paymentRef,
            docId,
            createdAt: new Date().toISOString(),
          }),
        },
        currentDocument: { exists: false },
      };

      const extraWrites: unknown[] = [markerWrite];
      if (outboxFields) {
        extraWrites.push({
          update: {
            name: firestoreDocumentName(env, `paymentDispatches/${creditId}`),
            fields: convertToFields({
              paymentRef,
              docId,
              status: "pending",
              attempts: 0,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              ...outboxFields,
            }),
          },
          currentDocument: { exists: false },
        });
      }

      const result = await firestoreUpdateWithPrecondition(
        env,
        `transactions/${docId}`,
        convertToFields(fields),
        updateTime,
        extraWrites,
      );

      if (result.ok) {
        return { ok: true, alreadyCredited: false, conflict: false };
      }
      return {
        ok: false,
        alreadyCredited: false,
        conflict: isConflict(result),
      };
    },

    async markDispatch({ paymentRef, status, error }) {
      const creditId = safeEventId(paymentRef);
      const existing = await firestoreGet(env, `paymentDispatches/${creditId}`);
      const base = existing?.fields
        ? convertFromFields(existing.fields as Record<string, unknown>)
        : {};
      await firestoreSet(env, `paymentDispatches/${creditId}`, convertToFields({
        ...base,
        status,
        lastError: error ? String(error).slice(0, 1000) : null,
        updatedAt: new Date().toISOString(),
        ...(status === "delivered" ? { deliveredAt: new Date().toISOString() } : {}),
      }));
    },

    async updateState({ docId, updateTime, fields }) {
      const result = await firestoreUpdateWithPrecondition(
        env,
        `transactions/${docId}`,
        convertToFields(fields),
        updateTime,
      );
      if (result.ok) return { ok: true, conflict: false };
      return { ok: false, conflict: isConflict(result) };
    },
  };
}

async function forwardToDomainWorker(
  env: Env,
  callbackUrl: string,
  txData: Record<string, unknown>,
  totalAmount: number,
  paymentRef: string,
  paymentMethod: "momo" | "card",
): Promise<boolean> {
  const includeReferral = !!txData.includeReferral;
  const platformSharePercentage = includeReferral
    ? Number(env.NEXT_PUBLIC_PLATFORM_SHARE_WITH_REFERRAL || 0.09)
    : Number(env.NEXT_PUBLIC_PLATFORM_SHARE || 0.1);
  const creatorSharePercentage = Number(env.NEXT_PUBLIC_CREATOR_SHARE || 0.9);
  const referralSharePercentage = Number(env.NEXT_PUBLIC_REFERRAL_SHARE || 0.01);

  const platformShare = Number(
    txData.platformFee ?? totalAmount * platformSharePercentage,
  );
  const creatorShare = Number(
    txData.creatorEarnings ?? totalAmount * creatorSharePercentage,
  );
  const referralShare = includeReferral
    ? Number(txData.referralEarnings ?? totalAmount * referralSharePercentage)
    : 0;
  const currency = txData.currency as string;
  if (!currency) {
    throw new Error("Payment callback missing currency");
  }

  try {
    const res = await fetch(callbackUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Internal-Auth": env.INTERNAL_AUTH_SECRET,
      },
      body: JSON.stringify({
        txData,
        totalAmount,
        paymentRef,
        paymentMethod,
        platformShare: roundCurrencyAmount(platformShare, currency),
        creatorShare: roundCurrencyAmount(creatorShare, currency),
        referralShare: roundCurrencyAmount(referralShare, currency),
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      console.error(
        `Callback to ${callbackUrl} failed: ${res.status} ${errText}`,
      );
      await logActivity(
        env,
        "error",
        "payment",
        `Callback to domain worker failed`,
        {
          callbackUrl,
          status: res.status,
          error: errText.slice(0, 500),
          paymentRef,
        },
      );
      return false;
    }
    return true;
  } catch (err) {
    console.error(`Callback to ${callbackUrl} error:`, err);
    await logActivity(
      env,
      "error",
      "payment",
      `Callback to domain worker error`,
      {
        callbackUrl,
        error: String(err),
        paymentRef,
      },
    );
    return false;
  }
}

async function handleGatheringPayment(
  env: Env,
  txData: Record<string, unknown>,
  totalAmount: number,
  txRef: string,
): Promise<boolean> {
  const currency = txData.currency as string;
  if (!currency) {
    throw new Error("Gathering payment missing currency");
  }
  const payoutField = currency === "RWF" ? "pendingPayout" : `pendingPayout${currency}`;
  const earningsField = currency === "RWF" ? "totalEarnings" : `totalEarnings${currency}`;
  const includeReferral = !!txData.includeReferral;
  const platformSharePercentage = includeReferral
    ? Number(env.NEXT_PUBLIC_PLATFORM_SHARE_WITH_REFERRAL || 0.09)
    : Number(env.NEXT_PUBLIC_PLATFORM_SHARE || 0.1);
  const creatorSharePercentage = Number(env.NEXT_PUBLIC_CREATOR_SHARE || 0.9);
  const referralSharePercentage = Number(env.NEXT_PUBLIC_REFERRAL_SHARE || 0.01);

  const platformShare = Number(
    txData.platformFee ?? totalAmount * platformSharePercentage,
  );
  const creatorShare = Number(
    txData.creatorEarnings ?? totalAmount * creatorSharePercentage,
  );
  const referralShare = includeReferral
    ? Number(txData.referralEarnings ?? totalAmount * referralSharePercentage)
    : 0;
  const platformAmount = roundCurrencyAmount(platformShare, currency);
  const creatorAmount = roundCurrencyAmount(creatorShare, currency);
  const referralAmount = roundCurrencyAmount(referralShare, currency);
  const creditedTotal = roundCurrencyAmount(totalAmount, currency);
  const safeRef = txRef.replace(/[^A-Za-z0-9_-]/g, "_");
  const now = new Date().toISOString();

  const documents: Array<{ path: string; fields: Record<string, unknown> }> = [
    {
      path: `platformIncome/${safeRef}_platform`,
      fields: convertToFields({
        amount: platformAmount,
        currency,
        txRef,
        reason: "gathering_ticket",
        createdAt: now,
      }),
    },
    {
      path: `creatorIncome/${safeRef}_creator`,
      fields: convertToFields({
        creatorUid: txData.creatorUid,
        amount: creatorAmount,
        currency,
        txRef,
        reason: "gathering_ticket",
        createdAt: now,
      }),
    },
    {
      path: `gatheringsAttendance/${safeRef}_attendance`,
      fields: convertToFields({
        gatheringId: txData.gatheringId,
        supporterId: (txData.supporterId as string) || "anonymous",
        supporterName: (txData.attendeeName as string) || "Anonymous",
        supporterEmail: (txData.attendeeEmail as string) || "",
        supporterPhoto: (txData.attendeePhoto as string) || "",
        creatorHandle: txData.creatorId,
        paid: true,
        amount: creditedTotal,
        currency,
        paymentRef: txRef,
        checkedIn: false,
        createdAt: now,
      }),
    },
    {
      path: `ticketSales/${safeRef}_ticket`,
      fields: convertToFields({
        creatorHandle: txData.creatorId,
        buyerId: (txData.supporterId as string) || "anonymous",
        transactionId: txRef,
        gatheringId: txData.gatheringId,
        ticketAmount: creditedTotal,
        currency,
        createdAt: now,
      }),
    },
  ];

  const increments: Array<{ path: string; fields: Record<string, number> }> = [
    {
      path: `creators/${txData.creatorId}`,
      fields: { [earningsField]: creatorAmount, [payoutField]: creatorAmount },
    },
    {
      path: `creatorGatherings/${txData.gatheringId}`,
      fields: { attendeesCount: 1 },
    },
  ];

  if (includeReferral && txData.referralUid) {
    documents.push({
      path: `creatorIncome/${safeRef}_referral`,
      fields: convertToFields({
        creatorUid: txData.referralUid,
        amount: referralAmount,
        currency,
        txRef,
        reason: "referral_commission",
        createdAt: now,
      }),
    });

    increments.push({
      path: `creators/${txData.referralId}`,
      fields: { [earningsField]: referralAmount, [payoutField]: referralAmount },
    });
  }

  const ledger = isMoneyLedgerEnabled(env)
    ? buildPaymentLedger({
        paymentRef: txRef,
        source: "gathering",
        currency,
        totalAmount: creditedTotal,
        creatorUid: txData.creatorUid as string | undefined,
        creatorHandle: txData.creatorId as string,
        creatorShare: creatorAmount,
        platformShare: platformAmount,
        referralShare: referralAmount,
        referralUid: txData.referralUid as string | undefined,
        referralHandle: txData.referralId as string | undefined,
        createdAt: now,
      })
    : undefined;

  const markerFields = convertToFields({
    txRef,
    worker: "payments",
    type: "gathering",
    creatorId: txData.creatorId,
    creatorShare: creatorAmount,
    totalAmount: creditedTotal,
    currency,
    status: "applied",
    appliedAt: now,
  });
  if (ledger) Object.assign(markerFields, ledgerMarkerFields(ledger));

  const incrementValue = (val: number): Record<string, unknown> =>
    Number.isInteger(val)
      ? { integerValue: String(val) }
      : { doubleValue: val };
  const incrementWrite = (
    path: string,
    fields: Record<string, number>,
  ): Record<string, unknown> => ({
    transform: {
      document: firestoreDocumentName(env, path),
      fieldTransforms: Object.entries(fields)
        .filter(([, val]) => Number.isFinite(val) && val !== 0)
        .map(([fieldPath, val]) => ({ fieldPath, increment: incrementValue(val) })),
    },
  });

  const writes: unknown[] = [
    {
      update: {
        name: firestoreDocumentName(env, `paymentApplications/${safeRef}`),
        fields: markerFields,
      },
      currentDocument: { exists: false },
    },
    ...documents.map((document) => ({
      update: {
        name: firestoreDocumentName(env, document.path),
        fields: document.fields,
      },
    })),
    ...(ledger?.documents ?? []).map((document) => ({
      update: {
        name: firestoreDocumentName(env, document.path),
        fields: document.fields,
      },
      currentDocument: { exists: false },
    })),
    ...(ledger?.balances ?? []).map((group) => incrementWrite(group.path, group.fields)),
    ...increments.map((group) => incrementWrite(group.path, group.fields)),
  ];

  const result = await firestoreCommit(env, writes);
  if (!result.ok) {
    if (isConflict(result)) return true;
    console.error(
      `Gathering payment commit failed for ${txRef}:`,
      result.status,
      result.errorStatus ?? result.error ?? "",
    );
    await logActivity(env, "error", "payment", "Gathering payment commit failed", {
      txRef,
      status: result.status,
      error: result.error ?? result.errorStatus ?? "",
    });
    return false;
  }

  if (txData.creatorUid) {
    await createNotification(env, {
      userId: txData.creatorUid as string,
      type: "new_gathering",
      title: "New Ticket Sale!",
      message: `${(txData.attendeeName as string) || "Someone"} purchased a ticket for your gathering`,
      metadata: {
        txRef,
        gatheringId: txData.gatheringId,
        amount: creditedTotal,
        creatorShare: creatorAmount,
      },
      link: "/creator/gatherings",
      actorName: (txData.attendeeName as string) || undefined,
    });
  }

  await notifyAdmins(
    env,
    "Ticket Sale",
    `Ticket sale of ${creditedTotal.toLocaleString()} ${currency} from ${(txData.attendeeName as string) || "someone"}`,
    "/admin/transactions",
  );
  return true;
}

function dispatchSuccess(
  env: Env,
  txData: Record<string, unknown>,
  totalAmount: number,
  paymentRef: string,
  paymentMethod: "momo" | "card",
): () => Promise<boolean> {
  return async () => {
    const txType = (txData.type as string) || "support";
    const callbackUrl = getCallbackUrl(txType, env);
    try {
      if (callbackUrl) {
        return await forwardToDomainWorker(
          env,
          callbackUrl,
          txData,
          totalAmount,
          paymentRef,
          paymentMethod,
        );
      }
      return await handleGatheringPayment(env, txData, totalAmount, paymentRef);
    } catch (handlerErr) {
      console.error(
        `Payment ${paymentRef}: domain dispatch error:`,
        handlerErr,
      );
      await logActivity(
        env,
        "error",
        "payment",
        `Payment ${paymentRef}: domain dispatch error`,
        { error: String(handlerErr) },
      );
      return false;
    }
  };
}

export async function handlePaypackWebhook(
  env: Env,
  body: string,
  signature: string | null,
): Promise<{ received: boolean }> {
  const valid = await verifyPaypackSignature(
    body,
    env.PAYPACK_WEBHOOK_SECRET,
    signature,
  );
  if (!valid) {
    await logActivity(
      env,
      "error",
      "payment",
      "Momo webhook: Invalid signature",
      { signaturePresent: Boolean(signature) },
    );
    throw new WebhookError("INVALID_SIGNATURE", "Invalid signature", 401);
  }

  let payload: {
    event_kind?: unknown;
    ref?: unknown;
    status?: unknown;
    amount?: unknown;
    currency?: unknown;
    kind?: unknown;
    data?: {
      ref?: unknown;
      status?: unknown;
      amount?: unknown;
      currency?: unknown;
      kind?: unknown;
    };
  };
  try {
    payload = JSON.parse(body) as typeof payload;
  } catch {
    await logActivity(env, "error", "payment", "Momo webhook: Invalid JSON payload", {
      bodyPreview: body.slice(0, 200),
    }).catch(() => {});
    throw new WebhookError(
      "INVALID_PAYLOAD",
      "Invalid webhook JSON",
      400,
    );
  }

  const dataNode =
    payload.data && typeof payload.data === "object" ? payload.data : payload;
  const { ref, status, amount, currency, kind } = dataNode || {};
  if (typeof ref !== "string" || !ref.trim()) {
    await logActivity(env, "error", "payment", "Momo webhook: Missing transaction ref", {
      eventKind: typeof payload.event_kind === "string" ? payload.event_kind : undefined,
    }).catch(() => {});
    throw new WebhookError(
      "MISSING_REFERENCE",
      "Missing transaction ref",
      400,
    );
  }

  const normalizedRef = ref.trim();
  const docs = await firestoreQuery(env, "transactions", "ref", {
    stringValue: normalizedRef,
  });
  if (docs.length === 0) {
    const normalizedKind = typeof kind === "string" ? kind.trim().toUpperCase() : "";
    if (normalizedKind === "CASHOUT") {
      console.log("[paypack-webhook] ignoring unmatched cashout event", {
        ref: normalizedRef,
        status: String(status ?? ""),
      });
      return { received: true };
    }
    await logActivity(
      env,
      "error",
      "payment",
      "Momo webhook: Transaction not found",
      { ref: normalizedRef, kind: normalizedKind || undefined },
    );
    throw new WebhookError(
      "TRANSACTION_NOT_FOUND",
      "Transaction not found",
      404,
    );
  }

  const doc = docs[0];
  const docId = extractDocId(doc.name);
  const txData = convertFromFields(doc.fields);
  const updateTime = typeof doc.updateTime === "string" ? doc.updateTime : undefined;

  let verified;
  try {
    verified = verifyPaypackEvent(
      {
        ref: normalizedRef,
        status: String(status ?? ""),
        amount: typeof amount === "number" ? amount : Number(amount),
        currency: typeof currency === "string" ? currency : undefined,
      },
      txData,
    );
  } catch (err) {
    if (err instanceof WebhookError) {
      console.error("[paypack-webhook] verification failed", {
        code: err.code,
        message: err.message,
        ref: normalizedRef,
        eventStatus: String(status ?? ""),
        eventAmount: amount,
        eventCurrency: currency ?? null,
        storedAmount: txData.amount ?? null,
        storedCurrency: txData.currency ?? null,
      });
      await logActivity(env, "error", "payment", `Momo webhook rejected: ${err.message}`, {
        code: err.code,
        ref: normalizedRef,
        eventStatus: String(status ?? ""),
        eventAmount: typeof amount === "number" ? amount : Number(amount),
        eventCurrency: typeof currency === "string" ? currency : null,
        storedAmount: txData.amount ?? null,
        storedCurrency: txData.currency ?? null,
      }).catch(() => {});
    }
    throw err;
  }

  const result = await processPaymentEvent(createFirestoreEventStore(env), {
    eventId: `paypack:${normalizedRef}:${String(status ?? "").toLowerCase()}`,
    docId,
    updateTime,
    txData,
    nextState: verified.state,
    paymentRef: normalizedRef,
    provider: "paypack",
    providerStatus: String(status ?? ""),
    outboxFields:
      verified.state === "successful"
        ? {
            txType: (txData.type as string) || "support",
            paymentMethod: "momo",
            totalAmount: verified.amount,
            txData,
          }
        : undefined,
    dispatch:
      verified.state === "successful"
        ? dispatchSuccess(
            env,
            txData,
            verified.amount,
            normalizedRef,
            "momo",
          )
        : undefined,
  });

  if (result.duplicate) {
    console.log("[paypack-webhook] duplicate event ignored", { ref: normalizedRef });
  }

  return { received: true };
}

export interface ManualConfirmInput {
  ref?: string;
  docId?: string;
  adminUid: string;
  adminEmail?: string | null;
  note?: string;
}

export interface ManualConfirmResult {
  received: true;
  alreadySuccessful: boolean;
  ref: string;
  docId: string;
  credited: boolean;
  dispatched: boolean;
}

export async function confirmTransactionManually(
  env: Env,
  input: ManualConfirmInput,
): Promise<ManualConfirmResult> {
  const cleanRef = (input.ref || "").trim();
  const cleanDocId = (input.docId || "").trim();
  if (!cleanRef && !cleanDocId) {
    throw new WebhookError("MISSING_REFERENCE", "Transaction reference or docId is required", 400);
  }

  let doc: { name: string; fields: Record<string, unknown>; updateTime?: string } | null = null;
  if (cleanDocId) {
    const fetched = await firestoreGet(env, `transactions/${encodeURIComponent(cleanDocId)}`);
    if (fetched?.fields) {
      doc = {
        name: fetched.name || `transactions/${cleanDocId}`,
        fields: fetched.fields,
        updateTime: fetched.updateTime,
      };
    }
  }
  if (!doc && cleanRef) {
    const queried = await firestoreQuery(env, "transactions", "ref", { stringValue: cleanRef }, 1);
    if (queried[0]) {
      doc = queried[0];
    } else {
      const byId = await firestoreGet(env, `transactions/${encodeURIComponent(cleanRef)}`);
      if (byId?.fields) {
        doc = {
          name: byId.name || `transactions/${cleanRef}`,
          fields: byId.fields,
          updateTime: byId.updateTime,
        };
      }
    }
  }

  if (!doc) {
    throw new WebhookError("TRANSACTION_NOT_FOUND", "Transaction not found", 404);
  }

  const docId = extractDocId(doc.name);
  const txData = convertFromFields(doc.fields);
  const updateTime = typeof doc.updateTime === "string" ? doc.updateTime : undefined;
  const ref = String(txData.ref || cleanRef || docId).trim();
  const currentState = normalizePaymentState(txData.status);

  if (currentState === "successful") {
    return {
      received: true,
      alreadySuccessful: true,
      ref,
      docId,
      credited: false,
      dispatched: false,
    };
  }

  if (currentState === "failed" || currentState === "expired") {
    throw new WebhookError(
      "INVALID_STATE",
      `Cannot manually confirm a ${currentState} transaction.`,
      409,
    );
  }

  const totalAmount = Number(txData.amount ?? 0);
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    throw new WebhookError("STORED_AMOUNT_MISSING", "Stored transaction has no valid amount", 400);
  }

  const paymentMethod: "momo" | "card" =
    txData.paymentMethod === "card" || ref.startsWith("AGS-CARD-") ? "card" : "momo";

  let dispatched = false;
  const runDispatch = dispatchSuccess(env, txData, totalAmount, ref, paymentMethod);
  const result = await processPaymentEvent(createFirestoreEventStore(env), {
    eventId: `manual:${ref}:${docId}`,
    docId,
    updateTime,
    txData,
    nextState: "successful",
    extraFields: {
      confirmedManually: true,
      confirmedByUid: input.adminUid,
      ...(input.adminEmail ? { confirmedByEmail: input.adminEmail } : {}),
      ...(input.note ? { confirmationNote: input.note.slice(0, 500) } : {}),
      verifiedBy: "admin_manual",
    },
    paymentRef: ref,
    provider: "manual",
    providerStatus: "admin_manual_confirmed",
    outboxFields: {
      txType: (txData.type as string) || "support",
      paymentMethod,
      totalAmount,
      txData,
    },
    dispatch: async () => {
      const ok = await runDispatch();
      dispatched = ok;
      return ok;
    },
  });

  await logActivity(env, "info", "payment", `Transaction manually confirmed by admin`, {
    ref,
    docId,
    adminUid: input.adminUid,
    adminEmail: input.adminEmail || undefined,
    amount: totalAmount,
    currency: String(txData.currency || "RWF"),
    credited: result.credited,
    dispatched,
    note: input.note ? input.note.slice(0, 300) : undefined,
  }).catch(() => {});

  return {
    received: true,
    alreadySuccessful: false,
    ref,
    docId,
    credited: result.credited,
    dispatched,
  };
}

interface PesapalApiErrorShape {
  error_type?: string | null;
  type?: string | null;
  code?: string | null;
  message?: string | null;
}

function hasPesapalApiError(err: unknown): err is PesapalApiErrorShape {
  if (!err || typeof err !== "object") return Boolean(err);
  const rec = err as Record<string, unknown>;
  return Boolean(
    (typeof rec.code === "string" && rec.code.trim()) ||
    (typeof rec.message === "string" && rec.message.trim()) ||
    (typeof rec.error_type === "string" && rec.error_type.trim()) ||
    (typeof rec.type === "string" && rec.type.trim()),
  );
}

function formatPesapalApiError(err: unknown, fallback: string): string {
  if (!err || typeof err !== "object") return fallback;
  const rec = err as Record<string, unknown>;
  const msg = typeof rec.message === "string" ? rec.message.trim() : "";
  const code = typeof rec.code === "string" ? rec.code.trim() : "";
  if (msg && code) return `${msg} (${code})`;
  return msg || code || fallback;
}

export async function handlePesapalIPN(
  env: Env,
  body: PesapalIPNPayload,
): Promise<{
  orderNotificationType: string;
  orderTrackingId: string;
  orderMerchantReference: string;
  status: number;
}> {
  const OrderTrackingId =
    typeof body.OrderTrackingId === "string" ? body.OrderTrackingId.trim() : "";
  const OrderMerchantReference =
    typeof body.OrderMerchantReference === "string" ? body.OrderMerchantReference.trim() : "";
  const rawNotificationType =
    typeof body.OrderNotificationType === "string" ? body.OrderNotificationType.trim() : "";
  const OrderNotificationType = rawNotificationType.toUpperCase();

  if (OrderNotificationType !== "IPNCHANGE") {
    console.log("[pesapal-ipn] ignored notification type", {
      orderNotificationType: rawNotificationType,
      orderMerchantReference: OrderMerchantReference || undefined,
    });
    return {
      orderNotificationType: rawNotificationType,
      orderTrackingId: OrderTrackingId,
      orderMerchantReference: OrderMerchantReference,
      status: 200,
    };
  }

  if (!OrderTrackingId || !OrderMerchantReference) {
    await logActivity(env, "error", "payment", "Card IPN: Missing tracking or merchant reference", {
      trackingIdPresent: Boolean(OrderTrackingId),
      merchantRefPresent: Boolean(OrderMerchantReference),
    }).catch(() => {});
    throw new WebhookError(
      "MISSING_REFERENCE",
      "Missing Pesapal tracking or merchant reference",
      400,
    );
  }

  const pesapalUrl = (env.PESAPAL_URL || "").trim().replace(/\/+$/, "");
  const consumerKey = (env.PESAPAL_CONSUMER_KEY || "").trim();
  const consumerSecret = (env.PESAPAL_CONSUMER_SECRET || "").trim();
  if (!pesapalUrl || !consumerKey || !consumerSecret) {
    await logActivity(env, "error", "payment", "Card IPN: Pesapal configuration missing", {
      ref: OrderMerchantReference,
      hasUrl: Boolean(pesapalUrl),
      hasKey: Boolean(consumerKey),
      hasSecret: Boolean(consumerSecret),
    }).catch(() => {});
    throw new WebhookError(
      "PROVIDER_CONFIG_ERROR",
      "Pesapal configuration missing",
      500,
    );
  }

  let authRes: Response;
  try {
    authRes = await fetch(`${pesapalUrl}/api/Auth/RequestToken`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        consumer_key: consumerKey,
        consumer_secret: consumerSecret,
      }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (networkErr) {
    console.error("Pesapal IPN auth network error:", networkErr);
    await logActivity(env, "error", "payment", "Card IPN: Pesapal auth network failure", {
      ref: OrderMerchantReference,
      error: networkErr instanceof Error ? networkErr.message : String(networkErr),
    }).catch(() => {});
    throw new WebhookError(
      "PROVIDER_AUTH_FAILED",
      "Pesapal auth request failed",
      502,
    );
  }

  const authRawText = await authRes.text().catch(() => "");
  let authData: { token?: string; error?: unknown; message?: string } = {};
  try {
    authData = JSON.parse(authRawText) as typeof authData;
  } catch {}

  if (!authRes.ok || hasPesapalApiError(authData.error) || !authData.token) {
    const detail = formatPesapalApiError(
      authData.error,
      authData.message || authRawText || `HTTP ${authRes.status}`,
    );
    console.error("Pesapal IPN auth error:", authRes.status, detail);
    await logActivity(env, "error", "payment", "Card IPN: Pesapal auth failed", {
      status: authRes.status,
      ref: OrderMerchantReference,
      error: detail.slice(0, 500),
    }).catch(() => {});
    throw new WebhookError(
      "PROVIDER_AUTH_FAILED",
      "Pesapal auth failed",
      502,
    );
  }

  const token = authData.token;

  let statusRes: Response;
  try {
    statusRes = await fetch(
      `${pesapalUrl}/api/Transactions/GetTransactionStatus?orderTrackingId=${encodeURIComponent(OrderTrackingId)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(10000),
      },
    );
  } catch (networkErr) {
    console.error("Pesapal IPN status network error:", networkErr);
    await logActivity(env, "error", "payment", "Card IPN: Status check network failure", {
      ref: OrderMerchantReference,
      orderTrackingId: OrderTrackingId,
      error: networkErr instanceof Error ? networkErr.message : String(networkErr),
    }).catch(() => {});
    throw new WebhookError(
      "PROVIDER_STATUS_FAILED",
      "Transaction status check failed",
      502,
    );
  }

  const statusRawText = await statusRes.text().catch(() => "");
  let statusData: {
    payment_status_description?: string;
    payment_status?: string;
    status_code?: number | string;
    payment_method?: string;
    merchant_reference?: string;
    amount?: number | string;
    currency?: string;
    order_tracking_id?: string;
    error?: unknown;
    message?: string;
  } = {};
  try {
    statusData = JSON.parse(statusRawText) as typeof statusData;
  } catch {}

  if (!statusRes.ok || hasPesapalApiError(statusData.error)) {
    const detail = formatPesapalApiError(
      statusData.error,
      statusData.message || statusRawText || `HTTP ${statusRes.status}`,
    );
    console.error("Pesapal status check error:", statusRes.status, detail);
    await logActivity(env, "error", "payment", "Card IPN: Status check failed", {
      status: statusRes.status,
      ref: OrderMerchantReference,
      error: detail.slice(0, 500),
      orderTrackingId: OrderTrackingId,
    }).catch(() => {});
    throw new WebhookError(
      "PROVIDER_STATUS_FAILED",
      "Transaction status check failed",
      502,
    );
  }

  let docs = await firestoreQuery(env, "transactions", "ref", {
    stringValue: OrderMerchantReference,
  });

  if (docs.length === 0) {
    const byId = await firestoreGet(
      env,
      `transactions/${encodeURIComponent(OrderMerchantReference)}`,
    );
    if (byId?.fields) {
      docs = [
        {
          name: byId.name || `transactions/${OrderMerchantReference}`,
          fields: byId.fields,
          updateTime: byId.updateTime,
        },
      ];
    }
  }

  if (docs.length === 0) {
    await logActivity(env, "error", "payment", "Card IPN: Transaction not found", {
      ref: OrderMerchantReference,
      orderTrackingId: OrderTrackingId,
    });
    throw new WebhookError(
      "TRANSACTION_NOT_FOUND",
      "Transaction not found",
      404,
    );
  }

  const doc = docs[0];
  const docId = extractDocId(doc.name);
  const txData = convertFromFields(doc.fields);
  const updateTime = typeof doc.updateTime === "string" ? doc.updateTime : undefined;

  let verified;
  try {
    verified = verifyPesapalStatus({
      bodyTrackingId: OrderTrackingId,
      bodyMerchantReference: OrderMerchantReference,
      stored: { ...txData, ref: txData.ref || docId },
      status: statusData,
    });
  } catch (err) {
    if (err instanceof WebhookError) {
      console.error("[pesapal-ipn] verification failed", {
        code: err.code,
        message: err.message,
        ref: OrderMerchantReference,
        orderTrackingId: OrderTrackingId,
        reportedRef: statusData.merchant_reference ?? null,
        reportedAmount: statusData.amount ?? null,
        reportedCurrency: statusData.currency ?? null,
        storedAmount: txData.amount ?? null,
        storedCurrency: txData.currency ?? null,
      });
      await logActivity(env, "error", "payment", `Card IPN rejected: ${err.message}`, {
        code: err.code,
        ref: OrderMerchantReference,
        orderTrackingId: OrderTrackingId,
        reportedRef: statusData.merchant_reference ?? null,
        reportedAmount: statusData.amount ?? null,
        reportedCurrency: statusData.currency ?? null,
        storedAmount: txData.amount ?? null,
        storedCurrency: txData.currency ?? null,
      }).catch(() => {});
    }
    throw err;
  }

  const extraFields: Record<string, unknown> = {
    pesapal_tracking_id: OrderTrackingId,
    payment_method: statusData.payment_method || "card",
  };
  if (verified.bindTrackingId) {
    extraFields.orderTrackingId = OrderTrackingId;
  }

  const result = await processPaymentEvent(createFirestoreEventStore(env), {
    eventId: `pesapal:${OrderMerchantReference}:${OrderTrackingId}:${statusData.payment_status_description || statusData.status_code || "unknown"}`,
    docId,
    updateTime,
    txData,
    nextState: verified.state,
    extraFields,
    paymentRef: OrderMerchantReference,
    provider: "pesapal",
    providerStatus:
      statusData.payment_status_description ||
      String(statusData.status_code ?? ""),
    outboxFields:
      verified.state === "successful"
        ? {
            txType: (txData.type as string) || "support",
            paymentMethod: "card",
            totalAmount: verified.amount,
            txData,
          }
        : undefined,
    dispatch:
      verified.state === "successful"
        ? dispatchSuccess(
            env,
            txData,
            verified.amount,
            OrderMerchantReference,
            "card",
          )
        : undefined,
  });

  if (result.duplicate) {
    console.log("[pesapal-ipn] duplicate event ignored", {
      ref: OrderMerchantReference,
    });
  }

  return {
    orderNotificationType: rawNotificationType,
    orderTrackingId: OrderTrackingId,
    orderMerchantReference: OrderMerchantReference,
    status: 200,
  };
}


/**
 * Retry a previously recorded dispatch outbox record (AGA-PAY-004).
 * Returns true when the domain callback accepted the payment.
 */
export async function retryDispatchFromOutbox(
  env: Env,
  record: Record<string, unknown>,
): Promise<boolean> {
  const paymentRef = String(record.paymentRef ?? "");
  const txData = (record.txData as Record<string, unknown>) || {};
  const totalAmount = Number(record.totalAmount ?? txData.amount ?? 0);
  const paymentMethod =
    record.paymentMethod === "card" ? "card" : "momo";
  const txType =
    String(record.txType ?? txData.type ?? "support") || "support";
  if (!paymentRef || !Number.isFinite(totalAmount) || totalAmount <= 0) {
    return false;
  }

  const callbackUrl = getCallbackUrl(txType, env);
  try {
    if (callbackUrl) {
      return await forwardToDomainWorker(
        env,
        callbackUrl,
        txData,
        totalAmount,
        paymentRef,
        paymentMethod,
      );
    }
    return await handleGatheringPayment(env, txData, totalAmount, paymentRef);
  } catch (err) {
    console.error(`[dispatch-outbox] retry failed for ${paymentRef}`, err);
    return false;
  }
}

const MAX_DISPATCH_ATTEMPTS = 10;

async function markOutbox(
  env: Env,
  paymentRef: string,
  fields: Record<string, unknown>,
): Promise<void> {
  await firestoreSet(
    env,
    `paymentDispatches/${safeEventId(paymentRef)}`,
    convertToFields(fields),
  );
}

/**
 * Drain failed/stale outbox records. Called from the worker's scheduled
 * handler. Uses exponential backoff and a dead-letter terminal state.
 */
export async function drainDispatchOutbox(
  env: Env,
  limit = 20,
): Promise<{ processed: number; delivered: number; failed: number; dead: number }> {
  const summary = { processed: 0, delivered: 0, failed: 0, dead: 0 };
  const now = Date.now();

  let records: Array<Record<string, unknown>> = [];
  try {
    const failed = await firestoreQuery(env, "paymentDispatches", "status", {
      stringValue: "failed",
    }, limit);
    const pending = await firestoreQuery(env, "paymentDispatches", "status", {
      stringValue: "pending",
    }, limit);
    records = [...failed, ...pending]
      .map((d): Record<string, unknown> => ({
        name: d.name,
        ...convertFromFields(d.fields),
      }))
      .filter((r: Record<string, unknown>) => {
        // Only retry pending records older than two minutes so an in-flight
        // webhook dispatch is not duplicated.
        if (String(r.status) === "pending") {
          const created = Date.parse(String(r.createdAt ?? ""));
          return Number.isFinite(created) && now - created > 2 * 60 * 1000;
        }
        const next = Date.parse(String(r.nextAttemptAt ?? ""));
        return !Number.isFinite(next) || next <= now;
      })
      .slice(0, limit);
  } catch (err) {
    console.error("[dispatch-outbox] query failed", err);
    return summary;
  }

  for (const record of records) {
    summary.processed += 1;
    const base: Record<string, unknown> = { ...record };
    delete base.name;
    const paymentRef = String(record.paymentRef ?? "");
    const attempts = Number(record.attempts ?? 0) + 1;
    if (!paymentRef || attempts > MAX_DISPATCH_ATTEMPTS) {
      await markOutbox(env, paymentRef, {
        ...base,
        status: "dead",
        attempts,
        lastError: "max attempts exceeded",
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
      summary.dead += 1;
      continue;
    }

    const ok = await retryDispatchFromOutbox(env, record);
    if (ok) {
      await markOutbox(env, paymentRef, {
        ...base,
        status: "delivered",
        attempts,
        deliveredAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
      summary.delivered += 1;
      continue;
    }

    const backoffMs = Math.min(60 * 60 * 1000, 5000 * 2 ** (attempts - 1));
    await markOutbox(env, paymentRef, {
      ...base,
      status: "failed",
      attempts,
      lastError: "domain callback failed",
      nextAttemptAt: new Date(Date.now() + backoffMs).toISOString(),
      updatedAt: new Date().toISOString(),
    }).catch(() => {});
    summary.failed += 1;
  }

  return summary;
}

const STALL_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Transitions pending transactions older than 15 minutes into "stalled" using an
 * optimistic updateTime precondition so concurrent webhook updates are never overwritten.
 */
export async function expireStalePendingTransactions(
  env: Env,
  limit = 50,
): Promise<{ checked: number; stalled: number }> {
  const summary = { checked: 0, stalled: 0 };
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let docs: Array<{
    name: string;
    fields: Record<string, unknown>;
    updateTime?: string;
  }> = [];
  try {
    docs = await firestoreQuery(
      env,
      "transactions",
      "status",
      { stringValue: "pending" },
      limit,
    );
  } catch (err) {
    console.error("[stale-tx] query failed", err);
    return summary;
  }

  for (const doc of docs) {
    summary.checked += 1;
    const tx = convertFromFields(doc.fields);
    const tsRaw = String(tx.initiatedAt || tx.createdAt || "");
    const tsMs = Date.parse(tsRaw);
    if (!Number.isFinite(tsMs) || nowMs - tsMs < STALL_TIMEOUT_MS) continue;

    const docId = extractDocId(doc.name);
    const result = await firestoreUpdateWithPrecondition(
      env,
      `transactions/${docId}`,
      convertToFields({
        ...tx,
        status: "stalled",
        stalledAt: nowIso,
        updatedAt: nowIso,
      }),
      doc.updateTime,
    );
    if (result.ok) {
      summary.stalled += 1;
    }
  }

  return summary;
}
