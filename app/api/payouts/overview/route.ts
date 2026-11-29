import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/db/firebaseAdmin";
import { requireAuth } from "@/lib/authMiddleware";
import { buildPayoutOverview, enrichPayoutOverviewWithFx } from "@/lib/payouts/overview";
import { computeEarningsBreakdown } from "@/lib/payouts/earningsBreakdown";
import { resolveTargetPayoutAccount } from "@/lib/payouts/targetAccount";
import { loadFxSnapshot } from "@/lib/payouts/withdrawalConversion";

function parseTimeMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "string" || typeof value === "number") {
    const ms = Date.parse(String(value));
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof value === "object") {
    const record = value as { toMillis?: () => number; seconds?: number; _seconds?: number };
    if (typeof record.toMillis === "function") return record.toMillis();
    const sec = typeof record.seconds === "number" ? record.seconds : record._seconds;
    if (typeof sec === "number") return sec * 1000;
  }
  return 0;
}

export async function GET(request: NextRequest) {
  const authUser = await requireAuth(request);
  if (authUser instanceof NextResponse) return authUser;

  try {
    const [creatorSnap, currenciesSnap, verifSnap, incomeSnap, txByUidSnap] = await Promise.all([
      adminDb.collection("creators").where("uid", "==", authUser.uid).limit(1).get(),
      adminDb.collection("currencies").get(),
      adminDb.collection("verificationRequests").where("uid", "==", authUser.uid).limit(10).get(),
      adminDb
        .collection("creatorIncome")
        .where("creatorUid", "==", authUser.uid)
        .get()
        .catch(() => null),
      adminDb
        .collection("transactions")
        .where("creatorUid", "==", authUser.uid)
        .get()
        .catch(() => null),
    ]);

    if (creatorSnap.empty) {
      return NextResponse.json({ error: "Creator profile not found" }, { status: 404 });
    }

    const creatorDoc = creatorSnap.docs[0];
    const creatorHandle = String((creatorDoc.data() || {}).handle || creatorDoc.id || "");
    const txByHandleSnap = creatorHandle
      ? await adminDb
          .collection("transactions")
          .where("creatorId", "==", creatorHandle)
          .get()
          .catch(() => null)
      : null;

    const txById = new Map<string, Record<string, unknown> & { id: string }>();
    for (const snap of [txByUidSnap, txByHandleSnap]) {
      for (const docSnap of snap?.docs ?? []) {
        txById.set(docSnap.id, {
          id: docSnap.id,
          ...((docSnap.data() || {}) as Record<string, unknown>),
        });
      }
    }

    const incomeDocs = (incomeSnap?.docs ?? []).map((d) => ({
      id: d.id,
      ...((d.data() || {}) as Record<string, unknown>),
    }));
    const earningsBreakdown = computeEarningsBreakdown({
      incomeDocs,
      transactionDocs: Array.from(txById.values()),
    });

    const creatorData = (creatorDoc.data() || {}) as Record<string, unknown>;
    const policies = currenciesSnap.docs.map(
      (d) => (d.data() || {}) as { code?: unknown; payoutThreshold?: unknown },
    );

    const verifRows = verifSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() || {}) }) as Record<string, unknown>)
      .sort((a, b) => parseTimeMs(b.createdAt) - parseTimeMs(a.createdAt));
    const preferredVerif =
      verifRows.find((r) => String(r.status || "").toLowerCase() === "approved") ??
      verifRows[0] ??
      null;

    const overview = buildPayoutOverview(creatorData, policies);
    let snapshot = null;
    try {
      snapshot = await loadFxSnapshot();
    } catch {
      snapshot = null;
    }

    const spreadBps = Math.max(
      0,
      Math.min(
        9999,
        Math.trunc(
          Number(process.env.FX_WITHDRAWAL_SPREAD_BPS || process.env.FX_SPREAD_BPS || 150),
        ),
      ),
    );
    const enriched = enrichPayoutOverviewWithFx(overview, snapshot, spreadBps);
    const targetAccount = resolveTargetPayoutAccount(creatorData, preferredVerif);

    return NextResponse.json({
      ...enriched,
      targetAccount,
      earningsBreakdown,
    });
  } catch (error) {
    console.error("Failed to fetch payout overview:", error);
    return NextResponse.json({ error: "Failed to load payout overview" }, { status: 500 });
  }
}
