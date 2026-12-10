import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/db/firebaseAdmin";
import { requireAdmin } from "@/lib/authMiddleware";
import {
  getAppCommsEnvChecks,
  probeCommsWorkerDiagnostics,
  sanitizeCommsMessage,
  type RecentCommsError,
} from "@/lib/admin/commsDiagnostics";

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

async function loadRecentCommsErrors(): Promise<RecentCommsError[]> {
  const combined: RecentCommsError[] = [];

  try {
    const [sentSnap, logSnap] = await Promise.all([
      adminDb
        .collection("sentEmails")
        .orderBy("sentAt", "desc")
        .limit(80)
        .get()
        .catch(() => ({ docs: [] })),
      adminDb
        .collection("activityLogs")
        .orderBy("createdAt", "desc")
        .limit(100)
        .get()
        .catch(() => ({ docs: [] })),
    ]);

    for (const docSnap of sentSnap.docs) {
      const data = docSnap.data() as Record<string, unknown>;
      if (data.status !== "failed") continue;
      combined.push({
        id: `sent:${docSnap.id}`,
        source: "sentEmails",
        purpose: String(data.purpose || "email"),
        recipient: String(data.email || "unknown"),
        subject: String(data.subject || "(no subject)"),
        error: sanitizeCommsMessage(String(data.error || "Email delivery failed")),
        createdAt: toIsoSafe(data.sentAt),
      });
    }

    for (const docSnap of logSnap.docs) {
      const data = docSnap.data() as Record<string, unknown>;
      if (data.category !== "email" || data.level !== "error") continue;
      combined.push({
        id: `log:${docSnap.id}`,
        source: "activityLogs",
        purpose: String(data.purpose || "email"),
        recipient: String(data.recipients || data.userEmail || "unknown"),
        subject: String(data.subject || "(no subject)"),
        error: sanitizeCommsMessage(
          String(data.error || data.message || "Email worker error"),
        ),
        createdAt: toIsoSafe(data.createdAt),
      });
    }
  } catch (err) {
    console.error("Failed to fetch recent comms errors:", err);
  }

  return combined
    .sort((a, b) => {
      const aTime = a.createdAt ? Date.parse(a.createdAt) : 0;
      const bTime = b.createdAt ? Date.parse(b.createdAt) : 0;
      return bTime - aTime;
    })
    .slice(0, 15);
}

export async function GET(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  try {
    const [worker, recentErrors] = await Promise.all([
      probeCommsWorkerDiagnostics({
        internalAuthSecret: process.env.INTERNAL_AUTH_SECRET,
        authorizationHeader: request.headers.get("authorization"),
      }),
      loadRecentCommsErrors(),
    ]);

    return NextResponse.json(
      {
        checkedAt: new Date().toISOString(),
        worker,
        appEnvChecks: getAppCommsEnvChecks(),
        recentErrors,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (err) {
    console.error("Comms diagnostics route error:", err);
    return NextResponse.json(
      { error: "Failed to run Comms worker diagnostics" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
