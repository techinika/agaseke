import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/db/firebaseAdmin";
import { requireAdmin } from "@/lib/authMiddleware";
import { isCloudflareWafBlock } from "@/lib/admin/commsDiagnostics";
import {
  getPaymentsWorkerUrl,
  sanitizePaymentsMessage,
} from "@/lib/admin/paymentsDiagnostics";

const TERMINAL_FAILED_STATES = new Set([
  "failed",
  "failure",
  "cancelled",
  "canceled",
  "reversed",
  "expired",
  "declined",
]);

const TERMINAL_SUCCESS_STATES = new Set([
  "successful",
  "success",
  "completed",
  "paid",
]);

function roundByCurrency(amount: number, currency: string): number {
  const zeroDecimal = new Set(["RWF", "UGX", "JPY", "XOF", "XAF", "BIF", "DJF", "GNF", "KMF", "MGA"]);
  if (zeroDecimal.has(currency.toUpperCase())) {
    return Math.round(amount);
  }
  return Math.round(amount * 100) / 100;
}

function resolveWorkerUrlForType(txType: string): string {
  switch (txType) {
    case "store":
      return `${(process.env.NEXT_PUBLIC_STORE_WORKER_URL || "https://store.api.agaseke.me").replace(/\/+$/, "")}/api/store/callback`;
    case "booking":
      return `${(process.env.NEXT_PUBLIC_BOOKINGS_WORKER_URL || "https://bookings.api.agaseke.me").replace(/\/+$/, "")}/api/bookings/callback`;
    case "community":
      return `${(process.env.NEXT_PUBLIC_COMMUNITY_WORKER_URL || "https://community.api.agaseke.me").replace(/\/+$/, "")}/api/community/callback`;
    case "gathering":
      return "";
    default:
      return `${(process.env.NEXT_PUBLIC_SUPPORT_WORKER_URL || "https://support.api.agaseke.me").replace(/\/+$/, "")}/api/support/callback`;
  }
}

function getCommsUrl(): string {
  return (
    (process.env.NEXT_PUBLIC_COMMS_WORKER_URL || "https://comms.api.agaseke.me").replace(
      /\/+$/,
      "",
    )
  );
}

async function sendCommsEmailServer(
  purpose: string,
  data: Record<string, unknown>,
  authHeader: string | null,
): Promise<boolean> {
  const commsUrl = getCommsUrl();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "User-Agent": "Agaseke-Admin-ManualConfirm/1.0",
  };
  if (process.env.INTERNAL_AUTH_SECRET?.trim()) {
    headers["X-Internal-Auth"] = process.env.INTERNAL_AUTH_SECRET.trim();
  }
  if (authHeader?.trim()) {
    headers.Authorization = authHeader.trim();
  }

  try {
    const res = await fetch(`${commsUrl}/api/emails/send`, {
      method: "POST",
      headers,
      body: JSON.stringify({ purpose, data }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function applySupportDirectly(params: {
  txData: Record<string, unknown>;
  paymentRef: string;
  totalAmount: number;
  paymentMethod: "momo" | "card";
  platformShare: number;
  creatorShare: number;
  referralShare: number;
  authHeader: string | null;
}): Promise<{ applied: boolean; emailsDispatched: boolean }> {
  const { txData, paymentRef, totalAmount, paymentMethod } = params;
  const currency = String(txData.currency || "RWF").toUpperCase();
  const payoutField = currency === "RWF" ? "pendingPayout" : `pendingPayout${currency}`;
  const earningsField = currency === "RWF" ? "totalEarnings" : `totalEarnings${currency}`;
  const safeRef = paymentRef.replace(/[^A-Za-z0-9_-]/g, "_");
  const now = new Date().toISOString();

  const creatorId = String(txData.creatorId || txData.creatorHandle || "").trim();
  const creatorUid = String(txData.creatorUid || "").trim();
  if (!creatorId) {
    return { applied: false, emailsDispatched: false };
  }

  const supporterId = typeof txData.supporterId === "string" ? txData.supporterId : undefined;
  const isSignedInSupporter = Boolean(supporterId && supporterId !== "anonymous");
  const isAnonymous = !isSignedInSupporter || Boolean(txData.anonymous);
  const recordSupporterIdentity = isSignedInSupporter && !isAnonymous;
  const rawSupporterName = String(
    txData.supporterName || txData.buyerName || "",
  ).trim();
  const rawMessage = String(txData.message || "").trim();
  const includeReferral = Boolean(txData.includeReferral);

  const platformAmount = roundByCurrency(params.platformShare, currency);
  const creatorAmount = roundByCurrency(params.creatorShare, currency);
  const referralAmount = roundByCurrency(params.referralShare, currency);
  const creditedTotal = roundByCurrency(totalAmount, currency);

  const appRef = adminDb.collection("paymentApplications").doc(safeRef);
  const alreadyApplied = await adminDb.runTransaction(async (tx) => {
    const appSnap = await tx.get(appRef);
    if (appSnap.exists) {
      return true;
    }

    tx.create(appRef, {
      txRef: paymentRef,
      worker: "admin-manual-fallback",
      creatorId,
      creatorShare: creatorAmount,
      totalAmount: creditedTotal,
      currency,
      status: "applied",
      appliedAt: now,
    });

    tx.set(adminDb.collection("platformIncome").doc(`${safeRef}_platform`), {
      amount: platformAmount,
      currency,
      txRef: paymentRef,
      reason: paymentMethod === "momo" ? "flat_fee" : "card_payment_fee",
      createdAt: now,
    });

    tx.set(adminDb.collection("creatorIncome").doc(`${safeRef}_creator`), {
      creatorUid,
      amount: creatorAmount,
      currency,
      txRef: paymentRef,
      reason: "support",
      createdAt: now,
    });

    tx.set(
      adminDb
        .collection("supportedCreators")
        .doc(`${safeRef}_${recordSupporterIdentity ? "support" : "anon"}`),
      {
        creatorId,
        amount: creditedTotal,
        supporterId: recordSupporterIdentity ? supporterId : null,
        supporterPhoneNumber: recordSupporterIdentity ? String(txData.phone || "") : "",
        ...(rawSupporterName && recordSupporterIdentity
          ? { supporterName: rawSupporterName }
          : {}),
        anonymous: isAnonymous,
        ...(rawMessage ? { message: rawMessage } : {}),
        txRef: paymentRef,
        currency,
        createdAt: now,
      },
    );

    const creatorRef = adminDb.collection("creators").doc(creatorId);
    tx.set(
      creatorRef,
      {
        [earningsField]: FieldValue.increment(creatorAmount),
        [payoutField]: FieldValue.increment(creatorAmount),
        totalSupporters: FieldValue.increment(1),
        ...(recordSupporterIdentity && supporterId
          ? { supporterUids: { [supporterId]: true } }
          : {}),
      },
      { merge: true },
    );

    if (includeReferral && txData.referralUid && referralAmount > 0) {
      tx.set(adminDb.collection("creatorIncome").doc(`${safeRef}_referral`), {
        creatorUid: String(txData.referralUid),
        amount: referralAmount,
        currency,
        txRef: paymentRef,
        reason: "referral_commission",
        createdAt: now,
      });
      if (txData.referralId) {
        tx.set(
          adminDb.collection("creators").doc(String(txData.referralId)),
          {
            [earningsField]: FieldValue.increment(referralAmount),
            [payoutField]: FieldValue.increment(referralAmount),
          },
          { merge: true },
        );
      }
    }

    if (recordSupporterIdentity && supporterId) {
      tx.set(
        adminDb.collection("profiles").doc(supporterId),
        {
          totalSupport: FieldValue.increment(creditedTotal),
          totalSupportedCreators: FieldValue.increment(1),
        },
        { merge: true },
      );
    }

    return false;
  });

  if (alreadyApplied) {
    return { applied: true, emailsDispatched: false };
  }

  if (creatorUid) {
    await adminDb
      .collection("notifications")
      .add({
        userId: creatorUid,
        type: "support_received",
        title: "New Support Received!",
        message: `You received ${creditedTotal.toLocaleString()} ${currency} in support${isAnonymous ? " from an anonymous supporter" : ""}`,
        metadata: { txRef: paymentRef, amount: creditedTotal, creatorShare: creatorAmount },
        link: "/creator/supporters",
        ...(isAnonymous ? {} : { actorId: supporterId }),
        read: false,
        createdAt: now,
      })
      .catch(() => {});
  }

  let creatorEmail =
    typeof txData.creatorEmail === "string" ? txData.creatorEmail.trim() : "";
  const [creatorSnap, creatorProfileSnap] = await Promise.all([
    adminDb.collection("creators").doc(creatorId).get().catch(() => null),
    creatorUid
      ? adminDb.collection("profiles").doc(creatorUid).get().catch(() => null)
      : Promise.resolve(null),
  ]);

  const creatorData = creatorSnap?.exists ? (creatorSnap.data() as Record<string, unknown>) : null;
  const profileData = creatorProfileSnap?.exists
    ? (creatorProfileSnap.data() as Record<string, unknown>)
    : null;

  if (!creatorEmail && typeof profileData?.email === "string") {
    creatorEmail = profileData.email.trim();
  }
  if (!creatorEmail && typeof creatorData?.email === "string") {
    creatorEmail = creatorData.email.trim();
  }

  let emailOk = true;
  if (creatorEmail) {
    const sentCreator = await sendCommsEmailServer(
      "support_received",
      {
        creatorEmail,
        amount: `${creditedTotal.toLocaleString()} ${currency}`,
        supporterName: isAnonymous
          ? "An anonymous supporter"
          : rawSupporterName || "A supporter",
        message: rawMessage,
      },
      params.authHeader,
    );
    if (!sentCreator) emailOk = false;
  }

  const thankYouEnabled = creatorData?.supportThankYouEnabled !== false;
  if (recordSupporterIdentity && thankYouEnabled) {
    let supporterEmail =
      typeof txData.buyerEmail === "string" && txData.buyerEmail.trim()
        ? txData.buyerEmail.trim()
        : typeof txData.email === "string" && txData.email.trim()
          ? txData.email.trim()
          : "";
    let supporterDisplayName = rawSupporterName;

    if ((!supporterEmail || !supporterDisplayName) && supporterId) {
      const supSnap = await adminDb
        .collection("profiles")
        .doc(supporterId)
        .get()
        .catch(() => null);
      const supData = supSnap?.exists ? (supSnap.data() as Record<string, unknown>) : null;
      if (!supporterEmail && typeof supData?.email === "string") {
        supporterEmail = supData.email.trim();
      }
      if (!supporterDisplayName && supData) {
        const fullName = [
          typeof supData.firstName === "string" ? supData.firstName.trim() : "",
          typeof supData.lastName === "string" ? supData.lastName.trim() : "",
        ]
          .filter(Boolean)
          .join(" ");
        supporterDisplayName =
          (typeof supData.displayName === "string" && supData.displayName.trim()) ||
          (typeof supData.name === "string" && supData.name.trim()) ||
          fullName;
      }
    }

    if (supporterEmail) {
      const creatorDisplayName =
        (typeof creatorData?.emailBrandName === "string" && creatorData.emailBrandName.trim()) ||
        (typeof creatorData?.name === "string" && creatorData.name.trim()) ||
        (typeof txData.creatorName === "string" && txData.creatorName.trim()) ||
        creatorId;
      const creatorLogoUrl =
        (typeof creatorData?.emailBrandLogo === "string" && creatorData.emailBrandLogo.trim()) ||
        (typeof creatorData?.profilePicture === "string" && creatorData.profilePicture.trim()) ||
        "";
      const customThankYouMessage =
        typeof creatorData?.supportThankYouMessage === "string"
          ? creatorData.supportThankYouMessage.trim()
          : "";

      const sentThankYou = await sendCommsEmailServer(
        "support_thank_you",
        {
          creatorId,
          creatorHandle: creatorId,
          creatorName: String(creatorData?.name || txData.creatorName || creatorId),
          emailBrandName: creatorDisplayName,
          creatorLogoUrl,
          supporterId,
          supporterEmail,
          supporterName: supporterDisplayName || "there",
          customMessage: customThankYouMessage,
          amount: `${creditedTotal.toLocaleString()} ${currency}`,
        },
        params.authHeader,
      );
      if (!sentThankYou) emailOk = false;
    }
  }

  return { applied: true, emailsDispatched: emailOk };
}

export async function POST(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  let body: {
    ref?: unknown;
    docId?: unknown;
    verifiedReceived?: unknown;
    note?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (body?.verifiedReceived !== true) {
    return NextResponse.json(
      {
        error:
          "Please verify in your payment provider dashboard that the funds were received before confirming.",
      },
      { status: 400 },
    );
  }

  const requestedRef = typeof body.ref === "string" ? body.ref.trim() : "";
  const requestedDocId = typeof body.docId === "string" ? body.docId.trim() : "";
  const note =
    typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";

  if (!requestedRef && !requestedDocId) {
    return NextResponse.json(
      { error: "Transaction reference or document ID is required." },
      { status: 400 },
    );
  }

  try {
    let txSnap: FirebaseFirestore.DocumentSnapshot | null = null;
    if (requestedDocId) {
      const candidate = await adminDb.collection("transactions").doc(requestedDocId).get();
      if (candidate.exists) txSnap = candidate;
    }
    if (!txSnap && requestedRef) {
      const querySnap = await adminDb
        .collection("transactions")
        .where("ref", "==", requestedRef)
        .limit(1)
        .get();
      if (!querySnap.empty) {
        txSnap = querySnap.docs[0];
      } else {
        const directSnap = await adminDb.collection("transactions").doc(requestedRef).get();
        if (directSnap.exists) txSnap = directSnap;
      }
    }

    if (!txSnap || !txSnap.exists) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }

    const docId = txSnap.id;
    const txData = (txSnap.data() || {}) as Record<string, unknown>;
    const ref = String(txData.ref || requestedRef || docId).trim();
    const currentStatus = String(txData.status || "pending").trim().toLowerCase();

    if (TERMINAL_SUCCESS_STATES.has(currentStatus)) {
      return NextResponse.json({
        ok: true,
        alreadySuccessful: true,
        ref,
        docId,
        credited: false,
        dispatched: false,
      });
    }

    if (TERMINAL_FAILED_STATES.has(currentStatus)) {
      return NextResponse.json(
        { error: `Cannot manually confirm a ${currentStatus} transaction.` },
        { status: 409 },
      );
    }

    // 1. Try authoritative payments worker endpoint first
    const workerUrl = getPaymentsWorkerUrl();
    const internalSecret = (process.env.INTERNAL_AUTH_SECRET || "").trim();
    const authHeader = request.headers.get("authorization");

    try {
      const workerHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "Agaseke-Admin-ManualConfirm/1.0",
      };
      if (internalSecret) workerHeaders["X-Internal-Auth"] = internalSecret;
      if (authHeader) workerHeaders.Authorization = authHeader;

      const workerRes = await fetch(`${workerUrl}/api/payments/admin/confirm`, {
        method: "POST",
        headers: workerHeaders,
        body: JSON.stringify({
          ref,
          docId,
          note: note || undefined,
          adminUid: authUser.uid,
          adminEmail: authUser.email,
        }),
        signal: AbortSignal.timeout(12000),
      });

      const rawText = await workerRes.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsed = null;
      }

      if (workerRes.ok && parsed) {
        return NextResponse.json({
          ok: true,
          source: "worker",
          alreadySuccessful: Boolean(parsed.alreadySuccessful),
          ref: String(parsed.ref || ref),
          docId: String(parsed.docId || docId),
          credited: Boolean(parsed.credited),
          dispatched: Boolean(parsed.dispatched),
        });
      }

      const wafBlocked = isCloudflareWafBlock(
        workerRes.status,
        workerRes.headers,
        rawText,
        parsed,
      );
      if (
        !wafBlocked &&
        workerRes.status !== 404 &&
        workerRes.status !== 405 &&
        workerRes.status < 500
      ) {
        return NextResponse.json(
          {
            error: sanitizePaymentsMessage(
              String(parsed?.error || `Payments worker rejected confirmation (${workerRes.status})`),
            ),
          },
          { status: workerRes.status },
        );
      }
    } catch {
      // Fall through to atomic server-side confirmation fallback
    }

    // 2. Server-side atomic fallback (runs when worker isn't redeployed or WAF blocks server-to-worker fetch)
    const totalAmount = Number(txData.amount ?? 0);
    if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
      return NextResponse.json(
        { error: "Stored transaction does not have a valid positive amount." },
        { status: 400 },
      );
    }

    const currency = String(txData.currency || "RWF").toUpperCase();
    const txType = String(txData.type || "support").trim().toLowerCase() || "support";
    const paymentMethod: "momo" | "card" =
      txData.paymentMethod === "card" || ref.startsWith("AGS-CARD-") ? "card" : "momo";
    const safeRef = ref.replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 400);
    const now = new Date().toISOString();

    const includeReferral = Boolean(txData.includeReferral);
    const platformPct = includeReferral
      ? Number(process.env.NEXT_PUBLIC_PLATFORM_SHARE_WITH_REFERRAL || 0.09)
      : Number(process.env.NEXT_PUBLIC_PLATFORM_SHARE || 0.1);
    const creatorPct = Number(process.env.NEXT_PUBLIC_CREATOR_SHARE || 0.9);
    const referralPct = Number(process.env.NEXT_PUBLIC_REFERRAL_SHARE || 0.01);

    const platformShare = roundByCurrency(
      Number(txData.platformFee ?? totalAmount * platformPct),
      currency,
    );
    const creatorShare = roundByCurrency(
      Number(txData.creatorEarnings ?? totalAmount * creatorPct),
      currency,
    );
    const referralShare = includeReferral
      ? roundByCurrency(
          Number(txData.referralEarnings ?? totalAmount * referralPct),
          currency,
        )
      : 0;

    const txRef = adminDb.collection("transactions").doc(docId);
    const creditRef = adminDb.collection("paymentCredits").doc(safeRef);
    const dispatchRef = adminDb.collection("paymentDispatches").doc(safeRef);
    const eventRef = adminDb.collection("webhookEvents").doc(`manual_${safeRef}_${docId}`);

    const txOutcome = await adminDb.runTransaction(async (tx) => {
      const [freshTxSnap, creditSnap, eventSnap] = await Promise.all([
        tx.get(txRef),
        tx.get(creditRef),
        tx.get(eventRef),
      ]);

      if (!freshTxSnap.exists) {
        return { kind: "missing" as const };
      }

      const freshData = (freshTxSnap.data() || {}) as Record<string, unknown>;
      const freshStatus = String(freshData.status || "pending").trim().toLowerCase();
      if (TERMINAL_SUCCESS_STATES.has(freshStatus)) {
        return { kind: "already_successful" as const };
      }
      if (TERMINAL_FAILED_STATES.has(freshStatus)) {
        return { kind: "invalid_state" as const, status: freshStatus };
      }

      tx.update(txRef, {
        status: "successful",
        successfulAt: now,
        updatedAt: now,
        confirmedManually: true,
        confirmedByUid: authUser.uid,
        ...(authUser.email ? { confirmedByEmail: authUser.email } : {}),
        ...(note ? { confirmationNote: note } : {}),
        verifiedBy: "admin_manual",
      });

      if (!eventSnap.exists) {
        tx.create(eventRef, {
          eventId: `manual:${ref}:${docId}`,
          provider: "manual",
          providerStatus: "admin_manual_confirmed",
          paymentRef: ref,
          docId,
          createdAt: now,
        });
      }

      if (creditSnap.exists) {
        return { kind: "already_credited" as const };
      }

      tx.create(creditRef, {
        paymentRef: ref,
        docId,
        createdAt: now,
      });

      tx.set(dispatchRef, {
        paymentRef: ref,
        docId,
        status: "pending",
        attempts: 0,
        txType,
        paymentMethod,
        totalAmount,
        txData,
        createdAt: now,
        updatedAt: now,
      });

      return { kind: "credited" as const };
    });

    if (txOutcome.kind === "missing") {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }
    if (txOutcome.kind === "already_successful") {
      return NextResponse.json({
        ok: true,
        source: "fallback",
        alreadySuccessful: true,
        ref,
        docId,
        credited: false,
        dispatched: false,
      });
    }
    if (txOutcome.kind === "invalid_state") {
      return NextResponse.json(
        { error: `Cannot manually confirm a ${txOutcome.status} transaction.` },
        { status: 409 },
      );
    }

    let dispatched = false;
    let dispatchError: string | null = null;

    if (txOutcome.kind === "credited") {
      const callbackUrl = resolveWorkerUrlForType(txType);

      if (callbackUrl && internalSecret) {
        try {
          const cbRes = await fetch(callbackUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
              "User-Agent": "Agaseke-Admin-ManualConfirm/1.0",
              "X-Internal-Auth": internalSecret,
            },
            body: JSON.stringify({
              txData,
              totalAmount,
              paymentRef: ref,
              paymentMethod,
              platformShare,
              creatorShare,
              referralShare,
            }),
            signal: AbortSignal.timeout(10000),
          });
          if (cbRes.ok) {
            dispatched = true;
          } else {
            const cbErrText = await cbRes.text().catch(() => "");
            dispatchError = `Callback returned HTTP ${cbRes.status}: ${cbErrText.slice(0, 200)}`;
          }
        } catch (cbErr) {
          dispatchError =
            cbErr instanceof Error ? cbErr.message : "Callback request failed";
        }
      }

      if (!dispatched && (txType === "support" || txType === "gift")) {
        const directResult = await applySupportDirectly({
          txData,
          paymentRef: ref,
          totalAmount,
          paymentMethod,
          platformShare,
          creatorShare,
          referralShare,
          authHeader,
        });
        if (directResult.applied) {
          dispatched = true;
          dispatchError = directResult.emailsDispatched
            ? null
            : "Payment credited, but notification email could not be queued.";
        }
      }

      await dispatchRef
        .set(
          {
            status: dispatched ? "delivered" : "failed",
            lastError: dispatchError,
            updatedAt: new Date().toISOString(),
            ...(dispatched ? { deliveredAt: new Date().toISOString() } : {}),
          },
          { merge: true },
        )
        .catch(() => {});
    }

    await adminDb
      .collection("activityLogs")
      .add({
        level: "info",
        category: "payment",
        message: "Transaction manually confirmed by admin",
        ref,
        docId,
        adminUid: authUser.uid,
        adminEmail: authUser.email || null,
        amount: totalAmount,
        currency,
        credited: txOutcome.kind === "credited",
        dispatched,
        ...(note ? { note } : {}),
        createdAt: new Date().toISOString(),
      })
      .catch(() => {});

    return NextResponse.json({
      ok: true,
      source: "fallback",
      alreadySuccessful: false,
      ref,
      docId,
      credited: txOutcome.kind === "credited",
      dispatched,
      ...(dispatchError ? { warning: sanitizePaymentsMessage(dispatchError) } : {}),
    });
  } catch (error) {
    console.error("Manual transaction confirmation error:", error);
    return NextResponse.json(
      { error: "Failed to manually confirm transaction." },
      { status: 500 },
    );
  }
}
