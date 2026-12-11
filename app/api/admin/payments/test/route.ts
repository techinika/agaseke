import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/authMiddleware";
import { runPaymentsWorkerTest } from "@/lib/admin/paymentsDiagnostics";

export async function POST(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  try {
    const body = (await request.json().catch(() => null)) as {
      txRef?: unknown;
    } | null;

    const txRef =
      typeof body?.txRef === "string" && body.txRef.trim()
        ? body.txRef.trim().slice(0, 120)
        : undefined;

    const result = await runPaymentsWorkerTest({
      txRef,
      internalAuthSecret: process.env.INTERNAL_AUTH_SECRET,
      authorizationHeader: request.headers.get("authorization"),
    });

    const status = result.ok
      ? 200
      : result.httpStatus && result.httpStatus >= 400
        ? result.httpStatus
        : 502;

    return NextResponse.json(result, {
      status,
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("Admin payments test route error:", err);
    return NextResponse.json(
      {
        ok: false,
        error: "Failed to run payments provider & webhook test",
        httpStatus: 500,
        wafBlocked: false,
        diagnosticsDeployed: false,
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
