import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/authMiddleware";
import { sendAdminTestEmailToWorker } from "@/lib/admin/commsDiagnostics";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  try {
    const body = (await request.json().catch(() => null)) as {
      to?: unknown;
      subject?: unknown;
      message?: unknown;
    } | null;

    const fallbackRecipient =
      authUser.email ||
      process.env.NEXT_PUBLIC_ADMIN_EMAIL ||
      "agasekeforcreators@gmail.com";
    const to =
      typeof body?.to === "string" && body.to.trim()
        ? body.to.trim()
        : fallbackRecipient.trim();

    if (!EMAIL_PATTERN.test(to)) {
      return NextResponse.json(
        {
          ok: false,
          error: "Enter a valid recipient email address.",
          code: "InvalidRecipient",
          stage: "validation",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const subject =
      typeof body?.subject === "string" ? body.subject.trim().slice(0, 140) : undefined;
    const message =
      typeof body?.message === "string" ? body.message.trim().slice(0, 2000) : undefined;

    const result = await sendAdminTestEmailToWorker({
      to,
      subject,
      message,
      triggeredBy: authUser.email || authUser.uid,
      internalAuthSecret: process.env.INTERNAL_AUTH_SECRET,
      authorizationHeader: request.headers.get("authorization"),
    });

    const status = result.ok ? 200 : result.httpStatus && result.httpStatus >= 400 ? result.httpStatus : 502;
    return NextResponse.json(result, {
      status,
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("Admin test-email route error:", err);
    return NextResponse.json(
      {
        ok: false,
        error: "Failed to trigger test email",
        code: "InternalError",
        stage: "internal",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
