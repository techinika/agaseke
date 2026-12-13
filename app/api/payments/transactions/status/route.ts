import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/db/firebaseAdmin";

const STALL_TIMEOUT_MS = 15 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 60;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function getClientIp(request: NextRequest): string {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

function checkIpRateLimit(ip: string): boolean {
  const now = Date.now();
  const current = rateBuckets.get(ip);
  if (!current || current.resetAt <= now) {
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (current.count >= RATE_LIMIT_MAX) {
    return false;
  }
  current.count += 1;
  return true;
}

function normalizeStatus(tx: Record<string, unknown>, nowMs = Date.now()): string {
  const raw = String(tx.status ?? "").trim().toLowerCase() || "pending";
  if (raw === "success" || raw === "completed" || raw === "paid") return "successful";
  if (raw === "canceled") return "cancelled";
  if (raw === "stale") return "stalled";
  if (raw === "pending") {
    const tsRaw = String(tx.initiatedAt ?? tx.createdAt ?? "").trim();
    const tsMs = Date.parse(tsRaw);
    if (Number.isFinite(tsMs) && nowMs - tsMs >= STALL_TIMEOUT_MS) {
      return "stalled";
    }
  }
  return raw;
}

export async function GET(request: NextRequest) {
  const ip = getClientIp(request);
  if (!checkIpRateLimit(ip)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const ref = (request.nextUrl.searchParams.get("ref") || "").trim();
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(ref)) {
    return NextResponse.json(
      { error: "Valid transaction reference is required" },
      { status: 400 },
    );
  }

  try {
    let data: Record<string, unknown> | null = null;
    const directSnap = await adminDb.collection("transactions").doc(ref).get();
    if (directSnap.exists) {
      data = (directSnap.data() || {}) as Record<string, unknown>;
    } else {
      const queried = await adminDb
        .collection("transactions")
        .where("ref", "==", ref)
        .limit(1)
        .get();
      if (!queried.empty) {
        data = (queried.docs[0].data() || {}) as Record<string, unknown>;
      }
    }

    if (!data) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }

    const creatorHandle =
      typeof data.creatorId === "string" && data.creatorId.trim()
        ? data.creatorId.trim()
        : typeof data.creatorHandle === "string" && data.creatorHandle.trim()
          ? data.creatorHandle.trim()
          : undefined;

    return NextResponse.json({
      ref: typeof data.ref === "string" && data.ref.trim() ? data.ref.trim() : ref,
      status: normalizeStatus(data),
      amount: Number(data.amount) || 0,
      currency: typeof data.currency === "string" ? data.currency.trim().toUpperCase() : "",
      type: typeof data.type === "string" && data.type.trim() ? data.type.trim() : "support",
      anonymous: Boolean(data.anonymous) || data.supporterId === "anonymous",
      ...(creatorHandle ? { creatorId: creatorHandle } : {}),
    });
  } catch (error) {
    console.error("Transaction status lookup error:", error);
    return NextResponse.json(
      { error: "Failed to check transaction status" },
      { status: 500 },
    );
  }
}
