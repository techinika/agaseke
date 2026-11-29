import { NextRequest, NextResponse } from "next/server";
import { admin, adminDb } from "@/db/firebaseAdmin";
import { verifyAuthToken } from "@/lib/authMiddleware";

const NOTICE_ID_RE = /^[A-Za-z0-9_-]{3,128}$/;

export async function POST(request: NextRequest) {
  let body: { noticeId?: unknown };
  try {
    body = (await request.json()) as { noticeId?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const noticeId = typeof body.noticeId === "string" ? body.noticeId.trim() : "";
  if (!noticeId || !NOTICE_ID_RE.test(noticeId)) {
    return NextResponse.json({ error: "Invalid noticeId" }, { status: 400 });
  }

  try {
    const authUser = await verifyAuthToken(request);
    if (authUser?.uid) {
      await adminDb
        .collection("profiles")
        .doc(authUser.uid)
        .set(
          {
            dismissedNotices: admin.firestore.FieldValue.arrayUnion(noticeId),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true },
        );
    }

    return NextResponse.json({ ok: true, noticeId });
  } catch (error) {
    console.error("Failed to record notice dismissal:", error);
    return NextResponse.json(
      { error: "Failed to dismiss notice" },
      { status: 500 },
    );
  }
}
