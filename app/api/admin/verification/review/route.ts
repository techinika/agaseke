import { NextRequest, NextResponse } from "next/server";
import { admin, adminAuth, adminDb } from "@/db/firebaseAdmin";
import { requireAdmin } from "@/lib/authMiddleware";

const REQUEST_ID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const HANDLE_RE = /^[A-Za-z0-9_.-]{1,100}$/;

function cleanString(value: unknown, maxLen = 1000): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

export async function POST(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  let body: {
    requestId?: unknown;
    uid?: unknown;
    handle?: unknown;
    action?: unknown;
    reason?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const action = body.action;
  if (action !== "approve" && action !== "reject" && action !== "revoke") {
    return NextResponse.json(
      { error: "action must be approve, reject, or revoke" },
      { status: 400 },
    );
  }

  const requestId = cleanString(body.requestId, 128);
  const rawUid = cleanString(body.uid, 128);
  const rawHandle = cleanString(body.handle, 100);
  const reason =
    action === "reject" || action === "revoke"
      ? cleanString(body.reason, 1000)
      : "";

  if (action === "revoke" && reason.length < 3) {
    return NextResponse.json(
      { error: "A reason (at least 3 characters) is required to revoke verification" },
      { status: 400 },
    );
  }

  if (requestId && !REQUEST_ID_RE.test(requestId)) {
    return NextResponse.json({ error: "Invalid requestId" }, { status: 400 });
  }
  if (rawHandle && !HANDLE_RE.test(rawHandle)) {
    return NextResponse.json({ error: "Invalid creator handle" }, { status: 400 });
  }
  if (!requestId && !rawUid && !rawHandle) {
    return NextResponse.json(
      { error: "requestId, uid, or handle is required" },
      { status: 400 },
    );
  }

  try {
    const isApprove = action === "approve";
    const isRevoke = action === "revoke";
    let targetRequestSnap: FirebaseFirestore.DocumentSnapshot | null = null;
    if (requestId) {
      const snap = await adminDb.collection("verificationRequests").doc(requestId).get();
      if (!snap.exists) {
        return NextResponse.json(
          { error: "Verification request not found" },
          { status: 404 },
        );
      }
      targetRequestSnap = snap;
    }

    const requestData = (targetRequestSnap?.data() || {}) as Record<string, unknown>;
    let targetUid = rawUid || cleanString(requestData.uid, 128);
    let targetHandle =
      rawHandle ||
      cleanString(requestData.creatorHandle, 100) ||
      cleanString(requestData.handle, 100);

    let creatorSnap: FirebaseFirestore.DocumentSnapshot | null = null;
    if (targetHandle) {
      const snap = await adminDb.collection("creators").doc(targetHandle).get();
      if (snap.exists) {
        creatorSnap = snap;
        if (!targetUid) targetUid = cleanString(snap.data()?.uid, 128);
      }
    }
    if (!creatorSnap && targetUid) {
      const byUid = await adminDb
        .collection("creators")
        .where("uid", "==", targetUid)
        .limit(1)
        .get();
      if (!byUid.empty) {
        creatorSnap = byUid.docs[0];
        targetHandle = creatorSnap.id;
      }
    }

    if (!creatorSnap && !targetRequestSnap) {
      return NextResponse.json(
        { error: "Creator or verification request not found" },
        { status: 404 },
      );
    }

    const creatorData = (creatorSnap?.data() || {}) as Record<string, unknown>;
    const creatorName =
      cleanString(creatorData.name, 200) ||
      cleanString(requestData.creatorName, 200) ||
      cleanString(requestData.accountName, 200) ||
      targetHandle ||
      "Creator";

    const pendingSnap = targetUid
      ? await adminDb
          .collection("verificationRequests")
          .where("uid", "==", targetUid)
          .where("status", "in", isRevoke ? ["pending", "approved"] : ["pending"])
          .get()
      : null;

    const fallbackPendingDoc = !targetRequestSnap?.exists ? pendingSnap?.docs[0] ?? null : null;
    const effectiveRequestData = (
      targetRequestSnap?.exists
        ? requestData
        : (fallbackPendingDoc?.data() || {})
    ) as Record<string, unknown>;

    const resolvedCreatorName =
      cleanString(creatorData.name, 200) ||
      cleanString(effectiveRequestData.creatorName, 200) ||
      cleanString(effectiveRequestData.accountName, 200) ||
      targetHandle ||
      creatorName;

    const batch = adminDb.batch();
    const requestRefsToUpdate = new Map<string, FirebaseFirestore.DocumentReference>();
    if (
      targetRequestSnap?.exists &&
      (requestData.status === "pending" || (isRevoke && requestData.status === "approved"))
    ) {
      requestRefsToUpdate.set(targetRequestSnap.id, targetRequestSnap.ref);
    }
    if (pendingSnap) {
      for (const docSnap of pendingSnap.docs) {
        requestRefsToUpdate.set(docSnap.id, docSnap.ref);
      }
    }

    const reviewTimestamp = admin.firestore.FieldValue.serverTimestamp();
    const nextStatus = isApprove ? "approved" : isRevoke ? "revoked" : "rejected";

    for (const ref of requestRefsToUpdate.values()) {
      batch.update(ref, {
        status: nextStatus,
        reviewedBy: authUser.uid,
        reviewedAt: reviewTimestamp,
        updatedAt: reviewTimestamp,
        rejectionReason: reason,
        ...(isRevoke
          ? {
              revocationReason: reason,
              revokedBy: authUser.uid,
              revokedAt: reviewTimestamp,
            }
          : {}),
        ...(targetHandle ? { creatorHandle: targetHandle, handle: targetHandle } : {}),
        ...(resolvedCreatorName ? { creatorName: resolvedCreatorName } : {}),
      });
    }

    if (creatorSnap?.exists) {
      const creatorUpdates: Record<string, unknown> = {
        verified: isApprove,
        verificationStatus: nextStatus,
        verificationSubmitted: true,
        verificationReviewedBy: authUser.uid,
        verificationReviewedAt: reviewTimestamp,
        verificationRejectionReason: reason,
        ...(isRevoke
          ? {
              verificationRevokedReason: reason,
              verificationRevokedBy: authUser.uid,
              verificationRevokedAt: reviewTimestamp,
            }
          : isApprove
            ? {
                verificationRevokedReason: "",
              }
            : {}),
        updatedAt: reviewTimestamp,
      };

      const resolvedRequestId = requestId || targetRequestSnap?.id || fallbackPendingDoc?.id || "";
      if (resolvedRequestId) {
        creatorUpdates.verificationRequestId = resolvedRequestId;
      }

      if (isApprove) {
        const reqPref = cleanString(effectiveRequestData.payoutPreference, 40).toLowerCase();
        const reqAccountNum = cleanString(effectiveRequestData.accountNumber, 80);
        const reqAccountName = cleanString(effectiveRequestData.accountName, 200);
        const reqBank = cleanString(effectiveRequestData.bankName, 120);
        const reqSwift = cleanString(effectiveRequestData.swiftCode, 40);
        const reqPayoutCurrency = cleanString(effectiveRequestData.payoutCurrency, 10).toUpperCase();
        const reqCountry = cleanString(effectiveRequestData.country, 16).toUpperCase();
        const reqPreferredMethodId = cleanString(effectiveRequestData.preferredPayoutMethodId, 64);
        const reqRoutingCode = cleanString(effectiveRequestData.routingCode, 60);
        const reqIban = cleanString(effectiveRequestData.iban, 80).toUpperCase();
        const reqBankCountry = cleanString(effectiveRequestData.bankCountry, 16).toUpperCase();
        const reqPhoneCode = cleanString(effectiveRequestData.phoneCode, 20);
        const reqMethods = Array.isArray(effectiveRequestData.payoutMethods)
          ? effectiveRequestData.payoutMethods
          : null;

        if (reqPref) {
          creatorUpdates.payoutPreference = reqPref;
          creatorUpdates.verifiedPayoutPreference = reqPref;
        }
        if (reqAccountNum) {
          creatorUpdates.payoutNumber = reqAccountNum;
          creatorUpdates.verifiedAccountNumber = reqAccountNum;
        }
        if (reqAccountName) {
          creatorUpdates.verifiedAccountName = reqAccountName;
        }
        if (reqBank) {
          creatorUpdates.network = reqBank;
          creatorUpdates.verifiedBankName = reqBank;
        }
        if (reqSwift) {
          creatorUpdates.verifiedSwiftCode = reqSwift;
        }
        if (reqPayoutCurrency) {
          creatorUpdates.payoutCurrency = reqPayoutCurrency;
          creatorUpdates.verifiedPayoutCurrency = reqPayoutCurrency;
        }
        if (reqCountry) {
          creatorUpdates.verifiedCountry = reqCountry;
        }
        if (reqRoutingCode) {
          creatorUpdates.verifiedRoutingCode = reqRoutingCode;
        }
        if (reqIban) {
          creatorUpdates.verifiedIban = reqIban;
        }
        if (reqBankCountry) {
          creatorUpdates.verifiedBankCountry = reqBankCountry;
        }
        if (reqPhoneCode) {
          creatorUpdates.verifiedPhoneCode = reqPhoneCode;
        }
        if (reqMethods && reqMethods.length > 0) {
          creatorUpdates.payoutMethods = reqMethods;
          creatorUpdates.payoutMethodsUpdatedAt = reviewTimestamp;
        }
        if (reqPreferredMethodId) {
          creatorUpdates.preferredPayoutMethodId = reqPreferredMethodId;
        }
      }

      batch.update(creatorSnap.ref, creatorUpdates);
    }

    let creatorEmail = cleanString(requestData.email, 254);
    if (!creatorEmail && targetUid) {
      try {
        const profileSnap = await adminDb.collection("profiles").doc(targetUid).get();
        creatorEmail = cleanString(profileSnap.data()?.email, 254);
      } catch {
        // ignore profile lookup error
      }
      if (!creatorEmail) {
        try {
          const userRecord = await adminAuth.getUser(targetUid);
          creatorEmail = userRecord.email || "";
        } catch {
          // ignore auth lookup error
        }
      }
    }

    if (targetUid) {
      const notifRef = adminDb.collection("notifications").doc();
      batch.set(notifRef, {
        userId: targetUid,
        type: isApprove
          ? "verification_approved"
          : isRevoke
            ? "verification_revoked"
            : "verification_rejected",
        title: isApprove
          ? "Verification Approved"
          : isRevoke
            ? "Verification Revoked"
            : "Verification Needs Attention",
        message: isApprove
          ? "Your creator account is verified! Payouts are now unlocked."
          : isRevoke
            ? `Your creator verification was revoked: ${reason}`
            : reason
              ? `Your verification request was not approved: ${reason}`
              : "Your verification request was not approved. Please review your details and resubmit.",
        link: "/creator/settings?tab=verification",
        read: false,
        createdAt: reviewTimestamp,
      });
    }

    const logRef = adminDb.collection("activityLogs").doc();
    batch.set(logRef, {
      level: isApprove ? "success" : "warning",
      category: "verification",
      message: `Verification ${action}: ${creatorName}${targetHandle ? ` (@${targetHandle})` : ""}${reason ? ` — ${reason}` : ""}`,
      creatorId: targetUid || null,
      creatorHandle: targetHandle || null,
      actorUid: authUser.uid,
      actorEmail: authUser.email ?? null,
      requestId: requestId || null,
      reason: reason || null,
      updatedRequestCount: requestRefsToUpdate.size,
      createdAt: reviewTimestamp,
    });

    await batch.commit();

    return NextResponse.json({
      ok: true,
      action,
      verified: isApprove,
      verificationStatus: nextStatus,
      requestId: requestId || targetRequestSnap?.id || null,
      updatedRequests: [...requestRefsToUpdate.keys()],
      uid: targetUid,
      handle: targetHandle,
      creatorName,
      email: creatorEmail,
    });
  } catch (error) {
    console.error("Admin verification review failed:", error);
    return NextResponse.json(
      { error: "Failed to review verification request" },
      { status: 500 },
    );
  }
}
