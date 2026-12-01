import { resolveHistoricalCurrency } from "@/lib/money/historicalCurrency";

export type EarningsSource =
  | "community"
  | "support"
  | "store"
  | "booking"
  | "gathering"
  | "referral"
  | "other";

export interface SourceCurrencyAmount {
  currency: string;
  amount: number;
}

export interface EarningsSourceSummary {
  source: EarningsSource;
  amounts: SourceCurrencyAmount[];
}

export interface EarningsBreakdown {
  bySource: Record<EarningsSource, Record<string, number>>;
  communityByCurrency: Record<string, number>;
  sources: EarningsSourceSummary[];
}

export const SUCCESSFUL_TRANSACTION_STATUSES = new Set([
  "successful",
  "success",
  "paid",
  "completed",
  "applied",
]);

export function isSuccessfulTransactionStatus(status: unknown): boolean {
  if (typeof status !== "string") return false;
  return SUCCESSFUL_TRANSACTION_STATUSES.has(status.trim().toLowerCase());
}

/**
 * Collections such as `creatorIncome`, `sales`, and `ticketSales` are created
 * by payment callbacks on settlement and legacy docs may omit `status`.
 * Treat missing/blank `status` as settled while rejecting explicit non-successful
 * statuses (e.g. pending, failed, cancelled, refunded, reversed).
 */
export function isSuccessfulOrUnsetStatus(status: unknown): boolean {
  if (status === undefined || status === null) return true;
  if (typeof status !== "string") return false;
  const trimmed = status.trim().toLowerCase();
  if (!trimmed) return true;
  return SUCCESSFUL_TRANSACTION_STATUSES.has(trimmed);
}

function roundCurrency(amount: number, currency: string): number {
  const decimals = currency === "USD" || currency === "EUR" || currency === "GBP" ? 2 : 0;
  const factor = 10 ** decimals;
  return Math.round(amount * factor) / factor;
}

function addCurrencyAmount(
  bucket: Record<string, number>,
  currency: string,
  amount: number,
): void {
  if (!Number.isFinite(amount) || amount <= 0) return;
  const code = (currency || "RWF").toUpperCase();
  bucket[code] = roundCurrency((bucket[code] ?? 0) + amount, code);
}

export function classifyIncomeSource(doc: Record<string, unknown>): EarningsSource {
  const reason = String(doc.reason || "").trim().toLowerCase();
  if (reason === "community_subscription" || reason === "community") return "community";
  if (reason === "support" || reason === "gift") return "support";
  if (
    reason === "store" ||
    reason === "store_sale" ||
    reason === "store_order" ||
    reason === "product_sale"
  ) {
    return "store";
  }
  if (reason === "booking" || reason === "booking_payment") return "booking";
  if (reason === "gathering" || reason === "gathering_ticket") return "gathering";
  if (reason === "referral_commission" || reason === "referral") return "referral";

  if (doc.communitySubscriptionId || doc.communityTierId) return "community";
  const txType = String(doc.type || "").trim().toLowerCase();
  if (txType === "community") return "community";
  if (txType === "support" || txType === "gift") return "support";
  if (txType === "store") return "store";
  if (txType === "booking") return "booking";
  if (txType === "gathering") return "gathering";

  return "other";
}

export function computeEarningsBreakdown(params: {
  incomeDocs: Array<Record<string, unknown> & { id?: string }>;
  transactionDocs?: Array<Record<string, unknown> & { id?: string }>;
}): EarningsBreakdown {
  const bySource: Record<EarningsSource, Record<string, number>> = {
    community: {},
    support: {},
    store: {},
    booking: {},
    gathering: {},
    referral: {},
    other: {},
  };

  const successfulTxRefs = new Set<string>();
  const nonSuccessfulTxRefs = new Set<string>();
  for (const tx of params.transactionDocs ?? []) {
    const ref = String(tx.ref || tx.txRef || tx.id || "").trim();
    if (!ref) continue;
    if (isSuccessfulTransactionStatus(tx.status)) {
      successfulTxRefs.add(ref);
    } else {
      nonSuccessfulTxRefs.add(ref);
    }
  }

  const recordedNonReferralRefs = new Set<string>();

  for (const doc of params.incomeDocs) {
    if (!isSuccessfulOrUnsetStatus(doc.status)) continue;

    const ref = String(doc.txRef || doc.ref || doc.id || "").trim();
    if (ref && nonSuccessfulTxRefs.has(ref) && !successfulTxRefs.has(ref)) continue;

    const source = classifyIncomeSource(doc);
    const currency = resolveHistoricalCurrency(doc);
    const amount = Number(doc.amount ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    addCurrencyAmount(bySource[source], currency, amount);
    if (ref && source !== "referral") {
      recordedNonReferralRefs.add(ref);
    }
  }

  for (const tx of params.transactionDocs ?? []) {
    if (!isSuccessfulTransactionStatus(tx.status)) continue;

    const ref = String(tx.ref || tx.txRef || tx.id || "").trim();
    if (ref && recordedNonReferralRefs.has(ref)) continue;

    const source = classifyIncomeSource(tx);
    const currency = resolveHistoricalCurrency(tx);
    const rawNet = tx.creatorEarnings ?? tx.creatorShare ?? tx.amount ?? tx.total ?? 0;
    const amount = Number(rawNet);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    addCurrencyAmount(bySource[source], currency, amount);
    if (ref) recordedNonReferralRefs.add(ref);
  }

  const orderedSources: EarningsSource[] = [
    "community",
    "support",
    "store",
    "booking",
    "gathering",
    "referral",
    "other",
  ];

  const sources: EarningsSourceSummary[] = orderedSources
    .map((source) => ({
      source,
      amounts: Object.entries(bySource[source])
        .filter(([, amount]) => amount > 0)
        .map(([currency, amount]) => ({ currency, amount })),
    }))
    .filter((entry) => entry.amounts.length > 0);

  return {
    bySource,
    communityByCurrency: { ...bySource.community },
    sources,
  };
}
