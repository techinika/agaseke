import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/db/firebaseAdmin";
import { verifyAuthToken } from "@/lib/authMiddleware";
import { isNoticeVisibleToUser, serializeNoticeDoc } from "@/lib/notices";

export async function GET(request: NextRequest) {
  try {
    const authUser = await verifyAuthToken(request);
    let isCreator = false;
    const dismissedIds = new Set<string>();

    if (authUser?.uid) {
      const profileSnap = await adminDb.collection("profiles").doc(authUser.uid).get();
      if (profileSnap.exists) {
        const profile = profileSnap.data() as Record<string, unknown>;
        isCreator = profile.type === "creator";
        if (Array.isArray(profile.dismissedNotices)) {
          for (const id of profile.dismissedNotices) {
            if (typeof id === "string" && id.trim()) {
              dismissedIds.add(id.trim());
            }
          }
        }
      }
      if (!isCreator) {
        const creatorSnap = await adminDb
          .collection("creators")
          .where("uid", "==", authUser.uid)
          .limit(1)
          .get();
        isCreator = !creatorSnap.empty;
      }
    }

    const snap = await adminDb
      .collection("systemNotices")
      .where("active", "==", true)
      .get();

    const nowMs = Date.now();
    const notices = snap.docs
      .map((doc) => serializeNoticeDoc(doc.id, doc.data() as Record<string, unknown>))
      .filter((notice) =>
        isNoticeVisibleToUser(notice, { isCreator, dismissedIds, nowMs }),
      )
      .sort((a, b) => {
        const aMs = a.createdAt ? Date.parse(a.createdAt) : 0;
        const bMs = b.createdAt ? Date.parse(b.createdAt) : 0;
        return bMs - aMs;
      });

    return NextResponse.json({ notices });
  } catch (error) {
    console.error("Failed to load active notices:", error);
    return NextResponse.json({ notices: [] }, { status: 200 });
  }
}
