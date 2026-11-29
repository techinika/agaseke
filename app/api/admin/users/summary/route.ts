import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/db/firebaseAdmin";
import { requireAdmin } from "@/lib/authMiddleware";

export async function GET(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  try {
    const [
      totalSnap,
      creatorsSnap,
      supportersSnap,
      adminsSnap,
      onboardedSnap,
      verifiedCreatorsSnap,
      pendingVerificationsSnap,
    ] = await Promise.all([
      adminDb.collection("profiles").count().get(),
      adminDb.collection("profiles").where("type", "==", "creator").count().get(),
      adminDb.collection("profiles").where("type", "==", "supporter").count().get(),
      adminDb.collection("profiles").where("isAdmin", "==", true).count().get(),
      adminDb.collection("profiles").where("onboarded", "==", true).count().get(),
      adminDb.collection("creators").where("verified", "==", true).count().get(),
      adminDb
        .collection("verificationRequests")
        .where("status", "==", "pending")
        .count()
        .get(),
    ]);

    return NextResponse.json({
      totalUsers: totalSnap.data().count,
      creators: creatorsSnap.data().count,
      supporters: supportersSnap.data().count,
      admins: adminsSnap.data().count,
      onboardedUsers: onboardedSnap.data().count,
      verifiedCreators: verifiedCreatorsSnap.data().count,
      pendingVerifications: pendingVerificationsSnap.data().count,
    });
  } catch (error) {
    console.error("Failed to fetch admin user summary:", error);
    return NextResponse.json(
      { error: "Failed to load user summary" },
      { status: 500 },
    );
  }
}
