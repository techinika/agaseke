import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/db/firebaseAdmin";
import { requireAdmin } from "@/lib/authMiddleware";
import { resolveHistoricalCurrency } from "@/lib/money";

const STALL_TIMEOUT_MS = 15 * 60 * 1000;
const ALLOWED_STATUSES = new Set([
  "all",
  "successful",
  "pending",
  "stalled",
  "failed",
  "cancelled",
]);
const ALLOWED_TYPES = new Set([
  "all",
  "support",
  "gift",
  "store",
  "booking",
  "gathering",
  "community",
]);
const ALLOWED_METHODS = new Set(["all", "momo", "card"]);

function toStr(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function toNum(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function toIsoString(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : value;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : "";
  }
  if (typeof value === "object") {
    const record = value as {
      toDate?: () => Date;
      toMillis?: () => number;
      seconds?: number;
      _seconds?: number;
    };
    if (typeof record.toDate === "function") {
      const d = record.toDate();
      return d && Number.isFinite(d.getTime()) ? d.toISOString() : "";
    }
    if (typeof record.toMillis === "function") {
      return new Date(record.toMillis()).toISOString();
    }
    const sec = typeof record.seconds === "number" ? record.seconds : record._seconds;
    if (typeof sec === "number" && Number.isFinite(sec)) {
      return new Date(sec * 1000).toISOString();
    }
  }
  return "";
}

function normalizeStatus(tx: Record<string, unknown>, createdAtIso: string, nowMs: number): string {
  const raw = toStr(tx.status).trim().toLowerCase() || "pending";
  if (raw === "success" || raw === "successful" || raw === "completed" || raw === "paid") {
    return "successful";
  }
  if (raw === "canceled" || raw === "cancelled") {
    return "cancelled";
  }
  if (raw === "stale" || raw === "stalled") {
    return "stalled";
  }
  if (raw === "pending") {
    const tsIso = toIsoString(tx.initiatedAt) || createdAtIso;
    const tsMs = Date.parse(tsIso);
    if (Number.isFinite(tsMs) && nowMs - tsMs >= STALL_TIMEOUT_MS) {
      return "stalled";
    }
    return "pending";
  }
  if (raw === "failure" || raw === "reversed" || raw === "declined" || raw === "expired") {
    return "failed";
  }
  return raw;
}

function inferMethod(tx: Record<string, unknown>, ref: string): string {
  const explicit = toStr(tx.paymentMethod).trim().toLowerCase();
  if (explicit === "card" || explicit === "momo") return explicit;
  if (
    toStr(tx.paymentProvider).toLowerCase() === "pesapal" ||
    ref.startsWith("AGS-CARD-") ||
    Boolean(toStr(tx.redirectUrl))
  ) {
    return "card";
  }
  if (toStr(tx.type) === "gathering" || Boolean(toStr(tx.phone))) {
    return "momo";
  }
  return explicit || "momo";
}

const TX_PROJECTION_FIELDS = [
  "ref",
  "providerRef",
  "orderTrackingId",
  "type",
  "status",
  "paymentMethod",
  "paymentProvider",
  "amount",
  "currency",
  "sourceCurrency",
  "sourceAmountMinor",
  "fxRate",
  "creatorId",
  "creatorHandle",
  "creatorUid",
  "creatorName",
  "supporterId",
  "initiatedBy",
  "supporterName",
  "buyerName",
  "attendeeName",
  "buyerEmail",
  "email",
  "attendeeEmail",
  "phone",
  "productId",
  "productName",
  "message",
  "createdAt",
  "initiatedAt",
  "successfulAt",
  "stalledAt",
  "cancelledAt",
  "failedAt",
  "retriedRef",
  "retryOfRef",
  "redirectUrl",
] as const;

function mapNormalizedTransaction(
  doc: FirebaseFirestore.QueryDocumentSnapshot,
  nowMs: number,
) {
  const data = (doc.data() || {}) as Record<string, unknown>;
  const ref = toStr(data.ref) || doc.id;
  const createdAt = toIsoString(data.createdAt) || toIsoString(data.initiatedAt);
  const status = normalizeStatus(data, createdAt, nowMs);
  const type = toStr(data.type).trim().toLowerCase() || "support";
  const paymentMethod = inferMethod(data, ref);

  return {
    id: doc.id,
    ref,
    providerRef: toStr(data.providerRef),
    orderTrackingId: toStr(data.orderTrackingId),
    type,
    status,
    paymentMethod,
    amount: toNum(data.amount),
    currency: resolveHistoricalCurrency(data),
    sourceCurrency: toStr(data.sourceCurrency),
    sourceAmountMinor: toNum(data.sourceAmountMinor),
    fxRate: toNum(data.fxRate),
    creatorId: toStr(data.creatorId) || toStr(data.creatorHandle),
    creatorUid: toStr(data.creatorUid),
    creatorName: toStr(data.creatorName),
    supporterId: toStr(data.supporterId),
    initiatedBy: toStr(data.initiatedBy),
    payerName:
      toStr(data.supporterName) ||
      toStr(data.buyerName) ||
      toStr(data.attendeeName) ||
      "",
    payerEmail:
      toStr(data.buyerEmail) ||
      toStr(data.email) ||
      toStr(data.attendeeEmail) ||
      "",
    phone: toStr(data.phone),
    productId: toStr(data.productId),
    productName: toStr(data.productName),
    message: toStr(data.message),
    createdAt,
    successfulAt: toIsoString(data.successfulAt),
    stalledAt: toIsoString(data.stalledAt),
    cancelledAt: toIsoString(data.cancelledAt),
    failedAt: toIsoString(data.failedAt),
    retriedRef: toStr(data.retriedRef),
    retryOfRef: toStr(data.retryOfRef),
    redirectUrl: toStr(data.redirectUrl),
  };
}

async function resolveCreatorNames(
  handles: string[],
): Promise<Record<string, string>> {
  const uniqueHandles = [...new Set(handles.filter(Boolean))];
  const nameByHandle: Record<string, string> = {};
  if (uniqueHandles.length === 0) return nameByHandle;

  try {
    const refs = uniqueHandles.map((h) => adminDb.collection("creators").doc(h));
    const snaps = await adminDb.getAll(...refs);
    for (const snap of snaps) {
      if (!snap.exists) continue;
      const name = toStr(snap.data()?.name).trim();
      if (name) nameByHandle[snap.id] = name;
    }
  } catch {
    await Promise.all(
      uniqueHandles.map(async (handle) => {
        try {
          const snap = await adminDb.collection("creators").doc(handle).get();
          const name = snap.exists ? toStr(snap.data()?.name).trim() : "";
          if (name) nameByHandle[handle] = name;
        } catch {
          // ignore missing creator lookup
        }
      }),
    );
  }
  return nameByHandle;
}

function selectProjection(
  queryRef: FirebaseFirestore.Query,
  fields: readonly string[],
): FirebaseFirestore.Query {
  const withSelect = queryRef as FirebaseFirestore.Query & {
    select?: (...fieldPaths: string[]) => FirebaseFirestore.Query;
  };
  return typeof withSelect.select === "function"
    ? withSelect.select(...fields)
    : queryRef;
}

async function fetchStatusCountsFast(nowMs: number): Promise<Record<string, number> | null> {
  try {
    const col = adminDb.collection("transactions");
    const [
      allSnap,
      successful1,
      successful2,
      successful3,
      successful4,
      pendingSnap,
      stalled1,
      stalled2,
      failed1,
      failed2,
      failed3,
      failed4,
      failed5,
      cancelled1,
      cancelled2,
    ] = await Promise.all([
      col.count().get(),
      col.where("status", "==", "successful").count().get(),
      col.where("status", "==", "success").count().get(),
      col.where("status", "==", "completed").count().get(),
      col.where("status", "==", "paid").count().get(),
      col.where("status", "==", "pending").select("createdAt", "initiatedAt").get(),
      col.where("status", "==", "stalled").count().get(),
      col.where("status", "==", "stale").count().get(),
      col.where("status", "==", "failed").count().get(),
      col.where("status", "==", "failure").count().get(),
      col.where("status", "==", "reversed").count().get(),
      col.where("status", "==", "declined").count().get(),
      col.where("status", "==", "expired").count().get(),
      col.where("status", "==", "cancelled").count().get(),
      col.where("status", "==", "canceled").count().get(),
    ]);

    let activePending = 0;
    let timedOutPending = 0;
    for (const d of pendingSnap.docs) {
      const data = (d.data() || {}) as Record<string, unknown>;
      const tsIso = toIsoString(data.initiatedAt) || toIsoString(data.createdAt);
      const tsMs = Date.parse(tsIso);
      if (Number.isFinite(tsMs) && nowMs - tsMs >= STALL_TIMEOUT_MS) {
        timedOutPending += 1;
      } else {
        activePending += 1;
      }
    }

    return {
      all: allSnap.data().count,
      successful:
        successful1.data().count +
        successful2.data().count +
        successful3.data().count +
        successful4.data().count,
      pending: activePending,
      stalled: stalled1.data().count + stalled2.data().count + timedOutPending,
      failed:
        failed1.data().count +
        failed2.data().count +
        failed3.data().count +
        failed4.data().count +
        failed5.data().count,
      cancelled: cancelled1.data().count + cancelled2.data().count,
    };
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;

  const { searchParams } = new URL(request.url);
  const rawPage = Number(searchParams.get("page") || "1");
  const rawPageSize = Number(searchParams.get("pageSize") || "25");
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.trunc(rawPage)) : 1;
  const pageSize = Number.isFinite(rawPageSize)
    ? Math.max(1, Math.min(100, Math.trunc(rawPageSize)))
    : 25;

  const statusParam = (searchParams.get("status") || "all").trim().toLowerCase();
  const statusFilter = ALLOWED_STATUSES.has(statusParam) ? statusParam : "all";

  const typeParam = (searchParams.get("type") || "all").trim().toLowerCase();
  const typeFilter = ALLOWED_TYPES.has(typeParam) ? typeParam : "all";

  const methodParam = (searchParams.get("method") || "all").trim().toLowerCase();
  const methodFilter = ALLOWED_METHODS.has(methodParam) ? methodParam : "all";

  const search = (searchParams.get("search") || "").trim().toLowerCase();

  try {
    const nowMs = Date.now();
    const isUnfiltered =
      statusFilter === "all" &&
      typeFilter === "all" &&
      methodFilter === "all" &&
      !search;

    if (isUnfiltered) {
      const fastCounts = await fetchStatusCountsFast(nowMs);
      if (fastCounts) {
        const total = fastCounts.all;
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const safePage = Math.min(page, totalPages);
        const start = (safePage - 1) * pageSize;

        try {
          const orderedQuery = adminDb
            .collection("transactions")
            .orderBy("createdAt", "desc")
            .offset(start)
            .limit(pageSize);
          const pageSnap = await selectProjection(orderedQuery, TX_PROJECTION_FIELDS).get();

          const pageRows = pageSnap.docs.map((d) => mapNormalizedTransaction(d, nowMs));
          const nameByHandle = await resolveCreatorNames(
            pageRows.filter((tx) => !tx.creatorName && tx.creatorId).map((tx) => tx.creatorId),
          );
          const transactions = pageRows.map((tx) => ({
            ...tx,
            creatorName: tx.creatorName || nameByHandle[tx.creatorId] || "",
          }));

          return NextResponse.json({
            transactions,
            total,
            page: safePage,
            pageSize,
            totalPages,
            counts: fastCounts,
          });
        } catch {
          // Fall through if orderBy("createdAt") is unavailable
        }
      }
    }

    let docs;
    try {
      const col = adminDb.collection("transactions");
      const snap = await selectProjection(col.orderBy("createdAt", "desc"), TX_PROJECTION_FIELDS).get();
      docs = snap.docs;
    } catch {
      const col = adminDb.collection("transactions");
      const snap = await selectProjection(col, TX_PROJECTION_FIELDS).get();
      docs = snap.docs;
    }

    const counts: Record<string, number> = {
      all: 0,
      successful: 0,
      pending: 0,
      stalled: 0,
      failed: 0,
      cancelled: 0,
    };

    const normalizedAll = docs.map((doc) => {
      const tx = mapNormalizedTransaction(doc, nowMs);
      counts.all += 1;
      if (tx.status in counts && tx.status !== "all") {
        counts[tx.status] += 1;
      }
      return tx;
    });

    normalizedAll.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

    const filtered = normalizedAll.filter((tx) => {
      if (statusFilter !== "all" && tx.status !== statusFilter) return false;
      if (typeFilter !== "all" && tx.type !== typeFilter) return false;
      if (methodFilter !== "all" && tx.paymentMethod !== methodFilter) return false;
      if (search) {
        const haystack = [
          tx.ref,
          tx.providerRef,
          tx.orderTrackingId,
          tx.creatorId,
          tx.creatorName,
          tx.payerName,
          tx.payerEmail,
          tx.phone,
          tx.productName,
          tx.supporterId,
          tx.initiatedBy,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(search)) return false;
      }
      return true;
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * pageSize;
    const pageRows = filtered.slice(start, start + pageSize);

    const nameByHandle = await resolveCreatorNames(
      pageRows.filter((tx) => !tx.creatorName && tx.creatorId).map((tx) => tx.creatorId),
    );

    const transactions = pageRows.map((tx) => ({
      ...tx,
      creatorName: tx.creatorName || nameByHandle[tx.creatorId] || "",
    }));

    return NextResponse.json({
      transactions,
      total,
      page: safePage,
      pageSize,
      totalPages,
      counts,
    });
  } catch (error) {
    console.error("Failed to fetch admin transactions:", error);
    return NextResponse.json(
      { error: "Failed to load transactions" },
      { status: 500 },
    );
  }
}
