import { NextRequest, NextResponse } from "next/server";
import { admin, adminDb } from "@/db/firebaseAdmin";
import { requireAdmin } from "@/lib/authMiddleware";
import {
  htmlToPlainText,
  sanitizeEmailHtml,
  sanitizeEmailUrl,
} from "@/lib/emailSanitizer";

export async function POST(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const subject =
    typeof body.subject === "string" ? body.subject.trim().slice(0, 200) : "";
  const rawHtml =
    typeof body.htmlMessage === "string" ? body.htmlMessage.trim() : "";
  const sanitizedHtml = rawHtml ? sanitizeEmailHtml(rawHtml) : "";
  const rawPlain =
    typeof body.message === "string" ? body.message.trim() : "";
  const plainMessage = rawPlain || (sanitizedHtml ? htmlToPlainText(sanitizedHtml) : "");

  if (!subject || (!sanitizedHtml && !plainMessage)) {
    return NextResponse.json(
      { error: "Subject and message are required" },
      { status: 400 },
    );
  }

  const targetLabel =
    typeof body.targetLabel === "string" && body.targetLabel.trim()
      ? body.targetLabel.trim().slice(0, 40)
      : "ALL";
  const sentCount =
    typeof body.sentCount === "number" && Number.isFinite(body.sentCount)
      ? Math.max(0, Math.floor(body.sentCount))
      : 0;
  const status = body.status === "failed" ? "failed" : "success";

  const ctaText =
    typeof body.ctaText === "string" ? body.ctaText.trim().slice(0, 80) : "";
  const ctaUrl = sanitizeEmailUrl(body.ctaUrl) || "";

  try {
    const ref = await adminDb.collection("adminBroadcasts").add({
      subject,
      message: plainMessage,
      htmlMessage: sanitizedHtml || null,
      ctaText: ctaText && ctaUrl ? ctaText : null,
      ctaUrl: ctaText && ctaUrl ? ctaUrl : null,
      targetLabel,
      sentCount,
      status,
      sentBy: authUser.uid,
      sentByEmail: authUser.email || null,
      sentAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return NextResponse.json({ ok: true, id: ref.id }, { status: 201 });
  } catch (error) {
    console.error("Failed to record admin broadcast:", error);
    return NextResponse.json(
      { error: "Failed to save broadcast archive" },
      { status: 500 },
    );
  }
}
