import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/db/firebaseAdmin";
import { requireAdmin } from "@/lib/authMiddleware";
import {
  getAppPaymentsEnvChecks,
  probePaymentsWorkerDiagnostics,
  sanitizePaymentsMessage,
  type RecentPaymentError,
} from "@/lib/admin/paymentsDiagnostics";

function toIsoSafe(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  if (typeof value === "object" && value !== null) {
    const maybe = value as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof maybe.toDate === "function") {
      return maybe.toDate().toISOString();
    }
    const seconds =
      typeof maybe.seconds === "number"
        ? maybe.seconds
        : typeof maybe._seconds === "number"
          ? maybe._seconds
          : null;
    if (seconds !== null) {
      return new Date(seconds * 1000).toISOString();
    }
  }
  return null;
}

async function loadRecentPaymentErrors(): Promise<RecentPaymentError[]> {
  const combined: RecentPaymentError[] = [];

  try {
    const [logsSnap, dispatchesSnap] = await Promise.all([
      adminDb
        .collection("activityLogs")
        .orderBy("createdAt", "desc")
        .limit(120)
        .get()
        .catch(() => ({ docs: [] })),
      adminDb
        .collection("paymentDispatches")
        .orderBy("updatedAt", "desc")
        .limit(40)
        .get()
        .catch(() => ({ docs: [] })),
    ]);

    for (const docSnap of logsSnap.docs) {
      const data = docSnap.data() as Record<string, unknown>;
      const category = String(data.category || "").toLowerCase();
      const level = String(data.level || "info").toLowerCase();
      if (category !== "payment" && category !== "support") continue;
      if (level !== "error" && level !== "warn") continue;

      const ref = String(
        data.ref || data.paymentRef || data.txRef || data.merchantRef || "",
      );
      combined.push({
        id: `log:${docSnap.id}`,
        source: "activityLogs",
        level,
        ref,
        message: sanitizePaymentsMessage(String(data.message || "Payment log event")),
        error: sanitizePaymentsMessage(
          String(
            data.error ||
              data.detail ||
              data.code ||
              data.message ||
              "Payment event error",
          ),
        ),
        createdAt: toIsoSafe(data.createdAt),
      });
    }

    for (const docSnap of dispatchesSnap.docs) {
      const data = docSnap.data() as Record<string, unknown>;
      const status = String(data.status || "").toLowerCase();
      if (status !== "failed" && status !== "dead") continue;

      combined.push({
        id: `dispatch:${docSnap.id}`,
        source: "paymentDispatches",
        level: status === "dead" ? "error" : "warn",
        ref: String(data.paymentRef || docSnap.id),
        message: `Domain callback (${String(data.txType || "payment")}) ${status}`,
        error: sanitizePaymentsMessage(
          String(data.lastError || `Dispatch ${status} after ${Number(data.attempts || 0)} attempt(s)`),
        ),
        createdAt: toIsoSafe(data.updatedAt || data.createdAt),
      });
    }
  } catch (err) {
    console.error("Failed to fetch recent payment errors:", err);
  }

  return combined
    .sort((a, b) => {
      const aTime = a.createdAt ? Date.parse(a.createdAt) : 0;
      const bTime = b.createdAt ? Date.parse(b.createdAt) : 0;
      return bTime - aTime;
    })
    .slice(0, 20);
}

export async function GET(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  try {
    const [worker, recentErrors] = await Promise.all([
      probePaymentsWorkerDiagnostics({
        internalAuthSecret: process.env.INTERNAL_AUTH_SECRET,
        authorizationHeader: request.headers.get("authorization"),
      }),
      loadRecentPaymentErrors(),
    ]);

    return NextResponse.json(
      {
        checkedAt: new Date().toISOString(),
        worker,
        appEnvChecks: getAppPaymentsEnvChecks(),
        recentErrors,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (err) {
    console.error("Payments diagnostics route error:", err);
    return NextResponse.json(
      { error: "Failed to run Payments worker diagnostics" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
