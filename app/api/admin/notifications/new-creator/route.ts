import { NextRequest, NextResponse } from "next/server";
import { createNotification } from "@/lib/adminNotifications";
import { adminDb } from "@/db/firebaseAdmin";
import { requireAuth } from "@/lib/authMiddleware";

export async function POST(req: NextRequest) {
  const authUser = await requireAuth(req);
  if (authUser instanceof NextResponse) return authUser;

  try {
    const body = (await req.json().catch(() => ({}))) as { creatorUid?: unknown };
    if (
      typeof body.creatorUid === "string" &&
      body.creatorUid &&
      body.creatorUid !== authUser.uid
    ) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const creatorSnap = await adminDb
      .collection("creators")
      .where("uid", "==", authUser.uid)
      .limit(1)
      .get();
    if (creatorSnap.empty) {
      return NextResponse.json({ error: "Creator profile not found" }, { status: 404 });
    }

    const creatorDoc = creatorSnap.docs[0];
    const creatorData = (creatorDoc.data() || {}) as Record<string, unknown>;
    if (creatorData.adminNewCreatorNotified === true) {
      return NextResponse.json({ success: true, deduplicated: true });
    }

    const creatorName =
      typeof creatorData.name === "string" && creatorData.name.trim()
        ? creatorData.name.trim().slice(0, 120)
        : creatorDoc.id;
    const handle = creatorDoc.id;

    await creatorDoc.ref.update({ adminNewCreatorNotified: true });

    const adminsSnap = await adminDb
      .collection("profiles")
      .where("isAdmin", "==", true)
      .get();

    for (const adminDoc of adminsSnap.docs) {
      await createNotification({
        userId: adminDoc.id,
        type: "new_creator",
        title: "New Creator",
        message: `${creatorName} (@${handle}) just joined as a creator`,
        link: `/admin/users`,
        actorName: creatorName,
        actorId: authUser.uid,
      });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("New creator notification error:", error);
    return NextResponse.json({ error: "Failed" }, { status: 500 });
  }
}