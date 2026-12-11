import { db } from "@/db/firebase";
import { collection, getDocs, limit, orderBy, query, where } from "firebase/firestore";
import { fetchCachedCurrencies } from "@/lib/referenceCache";
import { t } from "@/lib/i18n";
import type { Creator } from "@/types/creator";
import { resolveHistoricalCurrency } from "@/lib/money/historicalCurrency";
import {
  normalizePayoutCurrency,
  pendingPayoutField,
  totalEarningsField,
} from "@/lib/payouts/currency";
import {
  computeEarningsBreakdown,
  type EarningsBreakdown,
} from "@/lib/payouts/earningsBreakdown";
import { buildPayoutOverview, type CurrencyBalance } from "@/lib/payouts/overview";
import type {
  CreatorHomeSupport,
  CreatorHomeTransaction,
  CreatorHomeTransactionType,
} from "./types";

export interface CreatorHomeStats {
  pending: number;
  totalEarnings: number;
  supporters: number;
  currency: string;
  perCurrencyBalances: CurrencyBalance[];
  hasPayout: boolean;
  earningsBreakdown?: EarningsBreakdown;
}

export interface CreatorHomeData {
  stats: CreatorHomeStats;
  supports: CreatorHomeSupport[];
  transactions: CreatorHomeTransaction[];
}

function toTimestampMs(value: unknown): number {
  if (!value) return 0;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 0 : value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof value === "object") {
    const obj = value as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof obj.toDate === "function") {
      const d = obj.toDate();
      return Number.isNaN(d.getTime()) ? 0 : d.getTime();
    }
    const secs = typeof obj.seconds === "number" ? obj.seconds : obj._seconds;
    if (typeof secs === "number" && Number.isFinite(secs)) return secs * 1000;
  }
  return 0;
}

function normalizeTransactionType(doc: Record<string, unknown>): CreatorHomeTransactionType {
  const raw = String(doc.type || doc.reason || "").trim().toLowerCase();
  if (raw === "community" || raw === "community_subscription") return "community";
  if (raw === "store" || raw === "store_sale" || raw === "store_order") return "store";
  if (raw === "booking") return "booking";
  if (raw === "gathering") return "gathering";
  if (raw === "gift") return "gift";
  if (doc.communitySubscriptionId || doc.communityTierId) return "community";
  return "support";
}

function pickTransactionDetail(
  type: CreatorHomeTransactionType,
  tx: Record<string, unknown>,
): string | undefined {
  const raw =
    type === "community"
      ? tx.communityTierName ?? tx.tierName ?? tx.title
      : type === "store"
        ? tx.productName ?? tx.itemName ?? tx.title
        : type === "gathering"
          ? tx.gatheringTitle ?? tx.eventTitle ?? tx.title
          : type === "booking"
            ? tx.serviceTitle ?? tx.meetingType ?? tx.title
            : type === "gift"
              ? tx.giftName ?? tx.title
              : undefined;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed || undefined;
}

function firstNonEmptyString(values: unknown[]): string | undefined {
  for (const val of values) {
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

export const CREATOR_SPACE_RECENT_TRANSACTIONS_LIMIT = 10;

export function buildRecentTransactions(params: {
  transactionDocs: Array<Record<string, unknown> & { id: string }>;
  supportDocs: Array<Record<string, unknown> & { id: string }>;
  limitCount?: number;
}): CreatorHomeTransaction[] {
  const supportByRef = new Map<string, Record<string, unknown> & { id: string }>();
  for (const sup of params.supportDocs) {
    const ref = firstNonEmptyString([sup.txRef, sup.ref, sup.id]);
    if (ref) supportByRef.set(ref, sup);
  }

  const results: CreatorHomeTransaction[] = [];
  const seenRefs = new Set<string>();

  for (const tx of params.transactionDocs) {
    const txRef = firstNonEmptyString([tx.ref, tx.txRef, tx.id]);
    if (txRef) seenRefs.add(txRef);
    const matchedSupport = txRef ? supportByRef.get(txRef) : undefined;
    const type = normalizeTransactionType(tx);
    const anonymous = Boolean(tx.anonymous ?? matchedSupport?.anonymous);
    const resolvedName = anonymous
      ? t("creatorHome.anonymous")
      : firstNonEmptyString([
          tx.supporterName,
          tx.buyerName,
          tx.customerName,
          tx.memberName,
          tx.userName,
          tx.senderName,
          tx.guestName,
          matchedSupport?.supporterName,
        ]) ?? t("creatorHome.aSupporter");

    const rawAmount = tx.amount ?? tx.total ?? tx.creatorEarnings ?? 0;
    const amount = typeof rawAmount === "number" ? rawAmount : Number(rawAmount) || 0;
    const rawStatus = firstNonEmptyString([tx.status]);

    results.push({
      id: tx.id,
      txRef,
      type,
      name: resolvedName,
      detail: pickTransactionDetail(type, tx),
      amount,
      currency: resolveHistoricalCurrency(tx),
      status: rawStatus ? rawStatus.toLowerCase() : "pending",
      createdAt: tx.createdAt ?? tx.updatedAt ?? matchedSupport?.createdAt,
      anonymous,
    });
  }

  for (const sup of params.supportDocs) {
    const supRef = firstNonEmptyString([sup.txRef, sup.ref, sup.id]);
    if (supRef && seenRefs.has(supRef)) continue;
    const anonymous = Boolean(sup.anonymous);
    const name = anonymous
      ? t("creatorHome.anonymous")
      : firstNonEmptyString([sup.supporterName]) ?? t("creatorHome.aSupporter");
    const rawAmount = sup.amount ?? 0;
    const amount = typeof rawAmount === "number" ? rawAmount : Number(rawAmount) || 0;

    results.push({
      id: sup.id,
      txRef: supRef,
      type: "support",
      name,
      amount,
      currency: resolveHistoricalCurrency(sup),
      status: "successful",
      createdAt: sup.createdAt,
      anonymous,
    });
  }

  results.sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));
  const resolvedLimit = Math.min(
    Math.max(1, Math.trunc(params.limitCount ?? CREATOR_SPACE_RECENT_TRANSACTIONS_LIMIT)),
    CREATOR_SPACE_RECENT_TRANSACTIONS_LIMIT,
  );
  return results.slice(0, resolvedLimit);
}

export async function fetchCreatorHomeData(creator: Creator): Promise<CreatorHomeData> {
  const [creatorSnap, cachedCurrencies, incomeSnap, txUidSnap] = await Promise.all([
    getDocs(query(collection(db, "creators"), where("uid", "==", creator.uid))),
    fetchCachedCurrencies().catch(() => null),
    creator.uid
      ? getDocs(query(collection(db, "creatorIncome"), where("creatorUid", "==", creator.uid))).catch(
          () => null,
        )
      : Promise.resolve(null),
    creator.uid
      ? getDocs(query(collection(db, "transactions"), where("creatorUid", "==", creator.uid))).catch(
          () => null,
        )
      : Promise.resolve(null),
  ]);
  const creatorDoc = creatorSnap.docs[0];
  const creatorData = (creatorDoc?.data() as Record<string, unknown> | undefined) ?? {
    ...(creator as unknown as Record<string, unknown>),
  };
  const creatorCurrency = normalizePayoutCurrency(creatorData?.currency);
  const currency = creatorCurrency ?? "RWF";
  const creatorDocId = creatorDoc?.id || creator.uid;

  const policies =
    cachedCurrencies?.map(
      (d) => d as { code?: unknown; payoutThreshold?: unknown },
    ) ?? [];
  const overview = buildPayoutOverview(creatorData, policies);
  const activeBalances = overview.perCurrencyBalances.filter(
    (b) => b.pending > 0 || b.earnings > 0 || b.currency === currency,
  );

  const [supportsSnap, txHandleSnap] = await Promise.all([
    getDocs(
      query(
        collection(db, "supportedCreators"),
        where("creatorId", "==", creatorDocId),
        orderBy("createdAt", "desc"),
        limit(10),
      ),
    ),
    creatorDocId
      ? getDocs(query(collection(db, "transactions"), where("creatorId", "==", creatorDocId))).catch(
          () => null,
        )
      : Promise.resolve(null),
  ]);

  const txMap = new Map<string, Record<string, unknown> & { id: string }>();
  for (const txSnap of [txUidSnap, txHandleSnap]) {
    for (const d of txSnap?.docs ?? []) {
      txMap.set(d.id, { id: d.id, ...(d.data() as Record<string, unknown>) });
    }
  }
  const transactionDocs = Array.from(txMap.values());
  const incomeDocs = (incomeSnap?.docs ?? []).map((d) => ({
    id: d.id,
    ...(d.data() as Record<string, unknown>),
  }));
  const supportDocs: Array<Record<string, unknown> & { id: string }> = supportsSnap.docs.map(
    (d) => ({
      id: d.id,
      ...(d.data() as Record<string, unknown>),
    }),
  );

  const earningsBreakdown = computeEarningsBreakdown({
    incomeDocs,
    transactionDocs,
  });

  const supports: CreatorHomeSupport[] = supportDocs.map((data) => ({
    id: data.id,
    name:
      (data.supporterName as string) ||
      (data.anonymous ? t("creatorHome.anonymous") : t("creatorHome.aSupporter")),
    amount: typeof data.amount === "number" ? data.amount : 0,
    // Never override an explicit currency (e.g. USD) and never infer from
    // creator.currency; missing pre-Dec-2026 records resolve to RWF.
    currency: resolveHistoricalCurrency(data),
    createdAt: data.createdAt,
    anonymous: Boolean(data.anonymous),
  }));

  const transactions = buildRecentTransactions({
    transactionDocs,
    supportDocs,
    limitCount: 10,
  });

  const stats: CreatorHomeStats = {
    pending: Number(creatorData?.[pendingPayoutField(currency)] ?? 0),
    totalEarnings: Number(creatorData?.[totalEarningsField(currency)] ?? 0),
    supporters: Number(creatorData?.totalSupporters ?? 0),
    currency,
    perCurrencyBalances: activeBalances.length > 0 ? activeBalances : overview.perCurrencyBalances,
    hasPayout: Boolean(creatorData?.lastPayoutAt),
    earningsBreakdown,
  };

  return { stats, supports, transactions };
}
