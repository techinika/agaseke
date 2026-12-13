import type { Env } from "../types";
import {
  firestoreQuery,
  firestoreQueryAll,
  firestoreGet,
  convertFromFields,
} from "../firestore";

export interface UserTransaction {
  ref: string;
  type: string;
  status: string;
  currency: string;
  sourceCurrency: string;
  sourceAmountMinor: number;
  fxRate: number;
  paymentMethod: string;
  amount: number;
  createdAt: string;
  successfulAt: string;
  message: string;
  creatorId: string;
  creatorUid: string;
  creatorName: string;
  productId: string;
  productName: string;
  quantity: number;
  selectedSize: string;
  bookingId: string;
  gatheringId: string;
  attendeeName: string;
  communityTierId: string;
  communityInterval: string;
  communitySubscriptionId: string;
  redirectUrl: string;
  redirectUrlGeneratedAt: string;
  phone: string;
}

const MAX_TRANSACTIONS = 100;

export interface TransactionsPage {
  transactions: UserTransaction[];
  total: number;
  counts: Record<string, number>;
  limit: number;
  offset: number;
}

function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "number") return value;
  const n = Number(value as string);
  return Number.isFinite(n) ? n : 0;
}

const PRE_MULTI_CURRENCY_CUTOFF_MS = Date.parse("2026-12-01T00:00:00.000Z");
const STALL_TIMEOUT_MS = 15 * 60 * 1000;

function resolveTxCurrency(t: Record<string, unknown>): string {
  const explicit = toString(t.currency).trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(explicit)) return explicit;
  const rawDate = toString(t.createdAt) || toString(t.successfulAt);
  if (!rawDate) return "RWF";
  const ms = Date.parse(rawDate);
  if (!Number.isFinite(ms) || ms < PRE_MULTI_CURRENCY_CUTOFF_MS) return "RWF";
  return "";
}

function toString(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function normalizeReadStatus(t: Record<string, unknown>, nowMs: number): string {
  const raw = toString(t.status).trim().toLowerCase() || "pending";
  if (raw === "success" || raw === "completed" || raw === "paid") return "successful";
  if (raw === "canceled") return "cancelled";
  if (raw === "stale") return "stalled";
  if (raw === "pending") {
    const tsRaw = toString(t.initiatedAt) || toString(t.createdAt);
    const tsMs = Date.parse(tsRaw);
    if (Number.isFinite(tsMs) && nowMs - tsMs >= STALL_TIMEOUT_MS) {
      return "stalled";
    }
  }
  return raw;
}

export async function getUserTransactions(
  env: Env,
  uid: string,
  limit = 20,
  offset = 0
): Promise<TransactionsPage> {
  const [bySupporter, byInitiator] = await Promise.all([
    firestoreQueryAll(env, "transactions", "supporterId", { stringValue: uid }),
    firestoreQueryAll(env, "transactions", "initiatedBy", { stringValue: uid }),
  ]);

  const seen = new Set<string>();
  const raw: Array<Record<string, unknown>> = [];
  const nowMs = Date.now();

  for (const doc of [...bySupporter, ...byInitiator]) {
    const data = convertFromFields(doc.fields);
    const ref = toString(data.ref);
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    raw.push({
      ...data,
      __effectiveStatus: normalizeReadStatus(data, nowMs),
    });
  }

  raw.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

  const clampedLimit = Math.max(1, Math.min(limit, 50));
  const clampedOffset = Math.max(0, offset);

  const counts: Record<string, number> = {
    all: raw.length,
    successful: 0,
    pending: 0,
    stalled: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const t of raw) {
    const status = toString(t.__effectiveStatus);
    if (counts[status] !== undefined) counts[status] += 1;
  }

  const page = raw.slice(clampedOffset, clampedOffset + clampedLimit).slice(0, MAX_TRANSACTIONS);

  const distinctCreatorUids = [...new Set(raw.map((t) => toString(t.creatorUid)).filter(Boolean))];
  const nameByUid: Record<string, string> = {};
  await Promise.all(
    distinctCreatorUids.map(async (creatorUid) => {
      const profileDoc = await firestoreGet(env, `profiles/${creatorUid}`);
      if (profileDoc && profileDoc.fields) {
        const profile = convertFromFields(profileDoc.fields as Record<string, unknown>);
        const displayName = toString(profile.displayName);
        if (displayName) nameByUid[creatorUid] = displayName;
      }
    })
  );

  const missingCreatorHandles = [
    ...new Set(
      raw
        .filter((t) => {
          const uidKey = toString(t.creatorUid);
          return (!uidKey || !nameByUid[uidKey]) && Boolean(toString(t.creatorId));
        })
        .map((t) => toString(t.creatorId)),
    ),
  ];
  const nameByHandle: Record<string, string> = {};
  if (missingCreatorHandles.length > 0) {
    await Promise.all(
      missingCreatorHandles.map(async (handle) => {
        const creatorDoc = await firestoreGet(
          env,
          `creators/${encodeURIComponent(handle)}`,
        );
        if (creatorDoc && creatorDoc.fields) {
          const creator = convertFromFields(creatorDoc.fields as Record<string, unknown>);
          const creatorFullName = toString(creator.name);
          if (creatorFullName) nameByHandle[handle] = creatorFullName;
        }
      }),
    );
  }

  const transactions = page.map((t) => {
    const creatorUid = toString(t.creatorUid);
    const creatorHandle = toString(t.creatorId);
    const ref = toString(t.ref);
    const explicitMethod = toString(t.paymentMethod);
    const inferredMethod =
      explicitMethod ||
      (toString(t.paymentProvider) === "pesapal" ||
      ref.startsWith("AGS-CARD-") ||
      Boolean(toString(t.redirectUrl))
        ? "card"
        : toString(t.type) === "gathering"
          ? "momo"
          : "");
    return {
      ref,
      type: toString(t.type) || "support",
      status: toString(t.__effectiveStatus) || "pending",
      currency: resolveTxCurrency(t),
      sourceCurrency: toString(t.sourceCurrency),
      sourceAmountMinor: toNumber(t.sourceAmountMinor),
      fxRate: toNumber(t.fxRate),
      paymentMethod: inferredMethod,
      amount: toNumber(t.amount),
      createdAt: toString(t.createdAt),
      successfulAt: toString(t.successfulAt),
      message: toString(t.message),
      creatorId: creatorHandle,
      creatorUid,
      creatorName:
        nameByUid[creatorUid] ||
        nameByHandle[creatorHandle] ||
        toString(t.creatorName) ||
        "",
      productId: toString(t.productId),
      productName: toString(t.productName),
      quantity: toNumber(t.quantity),
      selectedSize: toString(t.selectedSize),
      bookingId: toString(t.bookingId),
      gatheringId: toString(t.gatheringId),
      attendeeName: toString(t.attendeeName),
      communityTierId: toString(t.communityTierId),
      communityInterval: toString(t.communityInterval),
      communitySubscriptionId: toString(t.communitySubscriptionId),
      redirectUrl: toString(t.redirectUrl),
      redirectUrlGeneratedAt: toString(t.redirectUrlGeneratedAt),
      phone: toString(t.phone),
    };
  });

  return {
    transactions,
    total: raw.length,
    counts,
    limit: clampedLimit,
    offset: clampedOffset,
  };
}

export interface PublicTransactionStatus {
  ref: string;
  status: string;
  amount: number;
  currency: string;
  type: string;
  anonymous: boolean;
  creatorId?: string;
}

export async function getPublicTransactionStatus(
  env: Env,
  ref: string,
): Promise<PublicTransactionStatus | null> {
  const cleanRef = ref.trim();
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(cleanRef)) {
    return null;
  }

  const docs = await firestoreQuery(env, "transactions", "ref", {
    stringValue: cleanRef,
  }, 1);
  let doc = docs[0];
  if (!doc) {
    const directDoc = await firestoreGet(
      env,
      `transactions/${encodeURIComponent(cleanRef)}`,
    );
    if (directDoc?.fields) {
      doc = { name: directDoc.name || `transactions/${cleanRef}`, fields: directDoc.fields };
    }
  }
  if (!doc?.fields) return null;

  const data = convertFromFields(doc.fields as Record<string, unknown>);
  const resolvedRef = toString(data.ref) || cleanRef;
  const status = normalizeReadStatus(data, Date.now());
  const creatorHandle = toString(data.creatorId) || toString(data.creatorHandle);

  return {
    ref: resolvedRef,
    status,
    amount: toNumber(data.amount),
    currency: resolveTxCurrency(data),
    type: toString(data.type) || "support",
    anonymous: Boolean(data.anonymous) || toString(data.supporterId) === "anonymous",
    ...(creatorHandle ? { creatorId: creatorHandle } : {}),
  };
}