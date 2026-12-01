import { NextRequest, NextResponse } from "next/server";
import { createNotification } from "@/lib/adminNotifications";
import { adminDb } from "@/db/firebaseAdmin";
import { requireAuth } from "@/lib/authMiddleware";

export async function POST(req: NextRequest) {
  const authUser = await requireAuth(req);
  if (authUser instanceof NextResponse) return authUser;

  try {
    const body = (await req.json().catch(() => ({}))) as { userId?: unknown };
    if (typeof body.userId === "string" && body.userId && body.userId !== authUser.uid) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const profileRef = adminDb.collection("profiles").doc(authUser.uid);
    const profileSnap = await profileRef.get();
    if (!profileSnap.exists) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }

    const profile = (profileSnap.data() || {}) as Record<string, unknown>;
    if (profile.adminNewUserNotified === true) {
      return NextResponse.json({ success: true, deduplicated: true });
    }

    const userName =
      typeof profile.displayName === "string" && profile.displayName.trim()
        ? profile.displayName.trim().slice(0, 120)
        : "Agaseke User";
    const userEmail =
      (typeof profile.email === "string" && profile.email.trim()) ||
      authUser.email ||
      "no email";

    await profileRef.update({ adminNewUserNotified: true });

    const adminsSnap = await adminDb
      .collection("profiles")
      .where("isAdmin", "==", true)
      .get();

    for (const adminDoc of adminsSnap.docs) {
      await createNotification({
        userId: adminDoc.id,
        type: "new_user",
        title: "New User",
        message: `${userName} (${userEmail}) just joined the platform`,
        link: "/admin/users",
        actorName: userName,
        actorId: authUser.uid,
      });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("New user notification error:", error);
    return NextResponse.json({ error: "Failed" }, { status: 500 });
  }
}