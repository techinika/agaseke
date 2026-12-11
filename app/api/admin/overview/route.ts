import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/db/firebaseAdmin";
import { requireAdmin } from "@/lib/authMiddleware";
import { resolveHistoricalCurrency, PAYMENT_RAIL_PROVIDER_LIST } from "@/lib/money";
import {
  normalizePayoutCurrency,
  totalEarningsField,
  type PayoutCurrency,
} from "@/lib/payouts/currency";
import { isSuccessfulTransactionStatus } from "@/lib/payouts/earningsBreakdown";

export const dynamic = "force-dynamic";

const TOP_EARNER_CURRENCIES = Array.from(
  new Set(
    PAYMENT_RAIL_PROVIDER_LIST.flatMap((provider) => provider.currencies)
      .map((code) => normalizePayoutCurrency(code))
      .filter((code): code is PayoutCurrency => code !== null),
  ),
);

type GrowthFilter = "7d" | "weekly" | "monthly" | "annual";
type TimeframeFilter = "day" | "week" | "month" | "annual";
type TxTypeKey = "support" | "store" | "booking" | "gathering" | "community";

export interface OverviewGrowthSeries {
  labels: string[];
  current: number[];
  previous: number[];
}

export interface OverviewCashflowPoint {
  label: string;
  income: number;
  payouts: number;
}

export interface OverviewTxBreakdownRow {
  successful: number;
  failed: number;
  pending: number;
  count: number;
}

export interface AdminOverviewPayload {
  generatedAt: number;
  stats: {
    incomeByCurrency: Record<string, number>;
    payoutsByCurrency: Record<string, number>;
    pendingByCurrency: Record<string, number>;
    transactionsByCurrency: Record<string, number>;
    avgByCurrency: Record<string, number>;
    profileCount: number;
    creatorCount: number;
    totalViews: number;
    totalSupports: number;
    totalProducts: number;
    totalGiveaways: number;
    totalOrders: number;
    newProfiles30d: number;
    prevProfiles30d: number;
    successfulTransactionCount: number;
    failedTransactionCount: number;
    pendingTransactionCount: number;
  };
  availableCurrencies: string[];
  growthSeries: Record<GrowthFilter, OverviewGrowthSeries>;
  cashflowByCurrency: Record<string, Record<TimeframeFilter, OverviewCashflowPoint[]>>;
  txBreakdownByCurrency: Record<
    string,
    Record<TimeframeFilter, Record<TxTypeKey, OverviewTxBreakdownRow>>
  >;
  topEarnerGroups: Array<{ currency: PayoutCurrency; earners: Record<string, unknown>[] }>;
  topViewed: Record<string, unknown>[];
}

const OVERVIEW_CACHE_TTL_MS = 30_000;
let cachedOverview: { expiresAt: number; payload: AdminOverviewPayload } | null = null;

function toDateSafe(value: unknown): Date | null {
  if (!value) return null;
  if (typeof value === "object" && value !== null && "toDate" in value && typeof (value as { toDate: () => Date }).toDate === "function") {
    const d = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof value === "object" && value !== null && "seconds" in value) {
    const sec = (value as { seconds?: unknown }).seconds;
    if (typeof sec === "number") return new Date(sec * 1000);
  }
  return null;
}

function currencyCodeOf(raw: Record<string, unknown>): string {
  return resolveHistoricalCurrency(raw) || "UNKNOWN";
}

function buildGrowthSeries(profileDates: Date[], now: Date): Record<GrowthFilter, OverviewGrowthSeries> {
  const countInRange = (start: Date, end: Date) => {
    let count = 0;
    const startMs = start.getTime();
    const endMs = end.getTime();
    for (const created of profileDates) {
      const ms = created.getTime();
      if (ms >= startMs && ms < endMs) count += 1;
    }
    return count;
  };

  const sevenDay: OverviewGrowthSeries = { labels: [], current: [], previous: [] };
  for (let i = 6; i >= 0; i--) {
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const dayEnd = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1);
    const prevStart = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() - 7);
    const prevEnd = new Date(prevStart.getFullYear(), prevStart.getMonth(), prevStart.getDate() + 1);
    sevenDay.labels.push(dayStart.toLocaleDateString("en-US", { weekday: "short" }));
    sevenDay.current.push(countInRange(dayStart, dayEnd));
    sevenDay.previous.push(countInRange(prevStart, prevEnd));
  }

  const weekly: OverviewGrowthSeries = { labels: [], current: [], previous: [] };
  for (let i = 7; i >= 0; i--) {
    const weekEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1 - i * 7);
    const weekStart = new Date(weekEnd.getTime() - 7 * 86_400_000);
    const prevEnd = new Date(weekStart);
    const prevStart = new Date(weekStart.getTime() - 7 * 86_400_000);
    weekly.labels.push(weekStart.toLocaleDateString("en-GB", { day: "numeric", month: "short" }));
    weekly.current.push(countInRange(weekStart, weekEnd));
    weekly.previous.push(countInRange(prevStart, prevEnd));
  }

  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthly: OverviewGrowthSeries = { labels: [], current: [], previous: [] };
  const currentMonth = now.getMonth();
  for (let i = 11; i >= 0; i--) {
    const monthIndex = (currentMonth - i + 12) % 12;
    const yearOffset = currentMonth - i < 0 ? -1 : 0;
    const year = now.getFullYear() + yearOffset;
    const monthStart = new Date(year, monthIndex, 1);
    const monthEnd = new Date(year, monthIndex + 1, 1);
    const prevMonthStart = new Date(year - 1, monthIndex, 1);
    const prevMonthEnd = new Date(year - 1, monthIndex + 1, 1);
    monthly.labels.push(months[monthIndex]);
    monthly.current.push(countInRange(monthStart, monthEnd));
    monthly.previous.push(countInRange(prevMonthStart, prevMonthEnd));
  }

  const annual: OverviewGrowthSeries = { labels: [], current: [], previous: [] };
  for (let i = 4; i >= 0; i--) {
    const year = now.getFullYear() - i;
    const yearStart = new Date(year, 0, 1);
    const yearEnd = new Date(year + 1, 0, 1);
    const prevStart = new Date(year - 1, 0, 1);
    annual.labels.push(String(year));
    annual.current.push(countInRange(yearStart, yearEnd));
    annual.previous.push(countInRange(prevStart, yearStart));
  }

  return { "7d": sevenDay, weekly, monthly, annual };
}

function buildCashflowForCurrency(
  incomeRows: Array<{ date: Date | null; amount: number }>,
  payoutRows: Array<{ date: Date | null; amount: number }>,
  now: Date,
): Record<TimeframeFilter, OverviewCashflowPoint[]> {
  const sumInRange = (items: Array<{ date: Date | null; amount: number }>, start: Date, end: Date) => {
    const startMs = start.getTime();
    const endMs = end.getTime();
    let total = 0;
    for (const item of items) {
      if (!item.date) continue;
      const ms = item.date.getTime();
      if (ms >= startMs && ms < endMs) total += item.amount;
    }
    return total;
  };

  const day: OverviewCashflowPoint[] = [];
  for (let i = 6; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
    day.push({
      label: start.toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
      income: sumInRange(incomeRows, start, end),
      payouts: sumInRange(payoutRows, start, end),
    });
  }

  const week: OverviewCashflowPoint[] = [];
  for (let i = 5; i >= 0; i--) {
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1 - i * 7);
    const start = new Date(end.getTime() - 7 * 86_400_000);
    week.push({
      label: start.toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
      income: sumInRange(incomeRows, start, end),
      payouts: sumInRange(payoutRows, start, end),
    });
  }

  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month: OverviewCashflowPoint[] = [];
  const currentMonth = now.getMonth();
  for (let i = 5; i >= 0; i--) {
    const monthIndex = (currentMonth - i + 12) % 12;
    const yearOffset = currentMonth - i < 0 ? -1 : 0;
    const year = now.getFullYear() + yearOffset;
    const start = new Date(year, monthIndex, 1);
    const end = new Date(year, monthIndex + 1, 1);
    month.push({
      label: months[monthIndex],
      income: sumInRange(incomeRows, start, end),
      payouts: sumInRange(payoutRows, start, end),
    });
  }

  const annual: OverviewCashflowPoint[] = [];
  for (let i = 3; i >= 0; i--) {
    const year = now.getFullYear() - i;
    const start = new Date(year, 0, 1);
    const end = new Date(year + 1, 0, 1);
    annual.push({
      label: String(year),
      income: sumInRange(incomeRows, start, end),
      payouts: sumInRange(payoutRows, start, end),
    });
  }

  return { day, week, month, annual };
}

function emptyBreakdown(): Record<TxTypeKey, OverviewTxBreakdownRow> {
  return {
    support: { successful: 0, failed: 0, pending: 0, count: 0 },
    community: { successful: 0, failed: 0, pending: 0, count: 0 },
    store: { successful: 0, failed: 0, pending: 0, count: 0 },
    booking: { successful: 0, failed: 0, pending: 0, count: 0 },
    gathering: { successful: 0, failed: 0, pending: 0, count: 0 },
  };
}

function serializeCreator(id: string, data: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify({ id, ...data }));
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;

  const forceRefresh = request.nextUrl.searchParams.get("refresh") === "1";
  const nowMs = Date.now();
  if (!forceRefresh && cachedOverview && cachedOverview.expiresAt > nowMs) {
    return NextResponse.json(cachedOverview.payload, {
      headers: { "Cache-Control": "no-store" },
    });
  }

  try {
    const now = new Date(nowMs);
    const [
      incomeSnap,
      profilesSnap,
      creatorsSnap,
      supportsCountSnap,
      productsCountSnap,
      giveawaysCountSnap,
      ordersCountSnap,
      payoutsSnap,
      transactionsSnap,
      viewsSnap,
      ...topEarnerSnaps
    ] = await Promise.all([
      adminDb
        .collection("platformIncome")
        .select("amount", "currency", "createdAt")
        .get(),
      adminDb.collection("profiles").select("createdAt").get(),
      adminDb.collection("creators").get(),
      adminDb.collection("supportedCreators").count().get(),
      adminDb.collection("storeProducts").count().get(),
      adminDb.collection("giveaways").count().get(),
      adminDb.collection("storeOrders").count().get(),
      adminDb.collection("payouts").select("amount", "currency", "createdAt").get(),
      adminDb
        .collection("transactions")
        .select("amount", "currency", "status", "type", "createdAt")
        .get(),
      adminDb
        .collection("creators")
        .orderBy("views", "desc")
        .limit(5)
        .get(),
      ...TOP_EARNER_CURRENCIES.map(async (currency) => {
        const field = totalEarningsField(currency);
        try {
          const snap = await adminDb
            .collection("creators")
            .orderBy(field, "desc")
            .limit(5)
            .get();
          return {
            currency,
            earners: snap.docs
              .map((d) => serializeCreator(d.id, d.data() as Record<string, unknown>))
              .filter((earner) => Number(earner[field] ?? 0) > 0),
          };
        } catch {
          return { currency, earners: [] as Record<string, unknown>[] };
        }
      }),
    ]);

    const currencySet = new Set<string>(["RWF"]);

    const incomeByCurrency: Record<string, number> = {};
    const incomeByCodeRows = new Map<string, Array<{ date: Date | null; amount: number }>>();
    for (const d of incomeSnap.docs) {
      const data = d.data() as Record<string, unknown>;
      const code = currencyCodeOf(data);
      const amount = Number(data.amount) || 0;
      currencySet.add(code);
      incomeByCurrency[code] = (incomeByCurrency[code] || 0) + amount;
      const list = incomeByCodeRows.get(code) ?? [];
      list.push({ date: toDateSafe(data.createdAt), amount });
      incomeByCodeRows.set(code, list);
    }

    const thirtyDaysMs = 30 * 86_400_000;
    let newProfiles30d = 0;
    let prevProfiles30d = 0;
    const profileDates: Date[] = [];
    for (const d of profilesSnap.docs) {
      const created = toDateSafe((d.data() as Record<string, unknown>).createdAt);
      if (!created) continue;
      profileDates.push(created);
      const age = nowMs - created.getTime();
      if (age >= 0 && age <= thirtyDaysMs) newProfiles30d += 1;
      else if (age > thirtyDaysMs && age <= 2 * thirtyDaysMs) prevProfiles30d += 1;
    }

    let totalViews = 0;
    const pendingByCurrency: Record<string, number> = {};
    for (const cDoc of creatorsSnap.docs) {
      const data = cDoc.data() as Record<string, unknown>;
      totalViews += Number(data.views) || 0;
      const rwfPending = Number(data.pendingPayout) || 0;
      if (rwfPending > 0) {
        pendingByCurrency.RWF = (pendingByCurrency.RWF || 0) + rwfPending;
      }
      for (const [key, value] of Object.entries(data)) {
        const match = key.match(/^pendingPayout([A-Z]{3})$/);
        if (!match) continue;
        const amount = Number(value) || 0;
        if (amount > 0) {
          pendingByCurrency[match[1]] = (pendingByCurrency[match[1]] || 0) + amount;
        }
      }
    }

    const payoutsByCurrency: Record<string, number> = {};
    const payoutsByCodeRows = new Map<string, Array<{ date: Date | null; amount: number }>>();
    for (const d of payoutsSnap.docs) {
      const data = d.data() as Record<string, unknown>;
      const code = currencyCodeOf(data);
      const amount = Number(data.amount) || 0;
      currencySet.add(code);
      payoutsByCurrency[code] = (payoutsByCurrency[code] || 0) + amount;
      const list = payoutsByCodeRows.get(code) ?? [];
      list.push({ date: toDateSafe(data.createdAt), amount });
      payoutsByCodeRows.set(code, list);
    }

    const transactionsByCurrency: Record<string, number> = {};
    const countsByCurrency: Record<string, number> = {};
    let successfulCount = 0;
    let failedCount = 0;
    let pendingCount = 0;

    const timeframeWindows: Record<TimeframeFilter, number> = {
      day: 7 * 86_400_000,
      week: 35 * 86_400_000,
      month: 180 * 86_400_000,
      annual: 3 * 365 * 86_400_000,
    };

    const txRecords: Array<{
      code: string;
      type: string;
      status: string;
      amount: number;
      createdDate: Date | null;
    }> = [];

    for (const d of transactionsSnap.docs) {
      const tx = d.data() as Record<string, unknown>;
      const code = currencyCodeOf(tx);
      const status = typeof tx.status === "string" ? tx.status : "";
      const amount = Number(tx.amount) || 0;
      currencySet.add(code);

      if (isSuccessfulTransactionStatus(status)) {
        transactionsByCurrency[code] = (transactionsByCurrency[code] || 0) + amount;
        countsByCurrency[code] = (countsByCurrency[code] || 0) + 1;
        successfulCount += 1;
      } else if (status === "failed") {
        failedCount += 1;
      } else if (status === "pending") {
        pendingCount += 1;
      }

      txRecords.push({
        code,
        type: String(tx.type || "support"),
        status,
        amount,
        createdDate: toDateSafe(tx.createdAt),
      });
    }

    const avgByCurrency: Record<string, number> = {};
    for (const [code, sum] of Object.entries(transactionsByCurrency)) {
      const count = countsByCurrency[code] || 1;
      avgByCurrency[code] = Math.round(sum / count);
    }

    const availableCurrencies = Array.from(currencySet).sort((a, b) =>
      a === "RWF" ? -1 : b === "RWF" ? 1 : a.localeCompare(b),
    );

    const cashflowByCurrency: Record<string, Record<TimeframeFilter, OverviewCashflowPoint[]>> = {};
    const txBreakdownByCurrency: Record<
      string,
      Record<TimeframeFilter, Record<TxTypeKey, OverviewTxBreakdownRow>>
    > = {};

    for (const code of availableCurrencies) {
      cashflowByCurrency[code] = buildCashflowForCurrency(
        incomeByCodeRows.get(code) ?? [],
        payoutsByCodeRows.get(code) ?? [],
        now,
      );
      txBreakdownByCurrency[code] = {
        day: emptyBreakdown(),
        week: emptyBreakdown(),
        month: emptyBreakdown(),
        annual: emptyBreakdown(),
      };
    }

    for (const tx of txRecords) {
      const currencyBuckets = txBreakdownByCurrency[tx.code];
      if (!currencyBuckets) continue;
      if (!(tx.type in currencyBuckets.day)) continue;
      const typeKey = tx.type as TxTypeKey;

      for (const tf of ["day", "week", "month", "annual"] as const) {
        if (tx.createdDate && nowMs - tx.createdDate.getTime() > timeframeWindows[tf]) {
          continue;
        }
        const row = currencyBuckets[tf][typeKey];
        row.count += 1;
        if (tx.status === "successful" || tx.status === "success") {
          row.successful += tx.amount;
        } else if (tx.status === "failed") {
          row.failed += tx.amount;
        } else if (tx.status === "pending") {
          row.pending += tx.amount;
        }
      }
    }

    const payload: AdminOverviewPayload = {
      generatedAt: nowMs,
      stats: {
        incomeByCurrency,
        payoutsByCurrency,
        pendingByCurrency,
        transactionsByCurrency,
        avgByCurrency,
        profileCount: profilesSnap.size,
        creatorCount: creatorsSnap.size,
        totalViews,
        totalSupports: supportsCountSnap.data().count,
        totalProducts: productsCountSnap.data().count,
        totalGiveaways: giveawaysCountSnap.data().count,
        totalOrders: ordersCountSnap.data().count,
        newProfiles30d,
        prevProfiles30d,
        successfulTransactionCount: successfulCount,
        failedTransactionCount: failedCount,
        pendingTransactionCount: pendingCount,
      },
      availableCurrencies,
      growthSeries: buildGrowthSeries(profileDates, now),
      cashflowByCurrency,
      txBreakdownByCurrency,
      topEarnerGroups: topEarnerSnaps.filter((group) => group.earners.length > 0),
      topViewed: viewsSnap.docs.map((d) =>
        serializeCreator(d.id, d.data() as Record<string, unknown>),
      ),
    };

    cachedOverview = { expiresAt: nowMs + OVERVIEW_CACHE_TTL_MS, payload };

    return NextResponse.json(payload, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Failed to build admin overview:", error);
    return NextResponse.json(
      { error: "Failed to load admin overview" },
      { status: 500 },
    );
  }
}
