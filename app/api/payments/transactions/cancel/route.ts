import { NextRequest, NextResponse } from "next/server";
import { optionalAuth, unauthorized } from "@/lib/authMiddleware";
import {
  cancelUserTransaction,
  TransactionRecoveryError,
} from "@/lib/payments/transactionRecovery";

export async function POST(request: NextRequest) {
  const authResult = await optionalAuth(request);
  if (authResult instanceof NextResponse) return authResult;

  let body: { ref?: unknown; guestToken?: unknown };
  try {
    body = (await request.json()) as { ref?: unknown; guestToken?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const guestToken =
    typeof body.guestToken === "string" ? body.guestToken.trim() : "";

  if (!authResult && !guestToken) {
    return unauthorized("Authentication required");
  }

  try {
    const result = await cancelUserTransaction({
      uid: authResult?.uid || "anonymous",
      userEmail: authResult?.email ?? null,
      ref: typeof body.ref === "string" ? body.ref : "",
      guestToken,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof TransactionRecoveryError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("Cancel transaction error:", error);
    return NextResponse.json(
      { error: "Failed to cancel payment" },
      { status: 500 },
    );
  }
}
