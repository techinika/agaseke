import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/db/firebaseAdmin";
import { optionalAuth } from "@/lib/authMiddleware";
import {
  assertMethodSupportsCurrency,
  fromMajor,
  getCurrencyDefinition,
  isCurrencyCode,
  type CurrencyCode,
} from "@/lib/money";

const FORBIDDEN_FIELDS = [
  "creatorUid",
  "supporterId",
  "buyerId",
  "initiatedBy",
  "productPrice",
  "platformFee",
  "creatorEarnings",
  "referralEarnings",
  "processorCost",
  "platformFeePayer",
  "includeReferral",
  "referralUid",
  "referralId",
  "status",
  "providerRef",
  "orderTrackingId",
  "pesapal_tracking_id",
] as const;

const LEGACY_ENABLED_CURRENCIES: readonly CurrencyCode[] = ["RWF", "USD"];
const DEFAULT_MAX_SUPPORT_MAJOR: Record<number, number> = {
  0: 10_000_000,
  2: 100_000,
  3: 100_000,
};

const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 10;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function getClientIp(request: NextRequest): string {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

function allowRateLimit(identity: string): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(identity);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(identity, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (bucket.count >= RATE_MAX) return false;
  bucket.count += 1;
  return true;
}

class SupportInitError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function roundMoney(value: number, currency: CurrencyCode): number {
  const factor = 10 ** getCurrencyDefinition(currency).minorUnit;
  return Math.round(value * factor) / factor;
}

function normalizeMomoPhone(raw: unknown): string {
  const input = str(raw);
  if (!input) {
    throw new SupportInitError(
      "MISSING_PHONE",
      "Phone number is required for MoMo payments",
    );
  }
  const digits = input.replace(/\D/g, "");
  let local = "";
  if (/^07[2389]\d{7}$/.test(digits)) {
    local = digits;
  } else if (/^2507[2389]\d{7}$/.test(digits)) {
    local = `0${digits.slice(3)}`;
  } else if (/^7[2389]\d{7}$/.test(digits)) {
    local = `0${digits}`;
  }
  if (!local) {
    throw new SupportInitError(
      "INVALID_PHONE",
      "Enter a valid Rwanda Mobile Money number (e.g. 078 000 0000)",
    );
  }
  return local;
}

function resolveCallbackBaseUrl(requestOrigin?: string | null): string {
  const configured = (process.env.NEXT_PUBLIC_BASE_URL || "https://agaseke.me")
    .trim()
    .replace(/\/+$/, "");
  const allowed = new Set<string>([
    "https://agaseke.me",
    "https://www.agaseke.me",
    "https://staging.agaseke.me",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]);
  try {
    allowed.add(new URL(configured).origin);
  } catch {
    // ignore malformed configured base URL
  }
  const origin = (requestOrigin || "").trim().replace(/\/+$/, "");
  if (origin && allowed.has(origin)) return origin;
  return configured;
}

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === "https:" ||
      (parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1"))
    );
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  const authResult = await optionalAuth(request);
  if (authResult instanceof NextResponse) return authResult;

  const ip = getClientIp(request);
  const rateIdentity = authResult ? `${authResult.uid}:${ip}` : `anon:${ip}`;
  if (!allowRateLimit(rateIdentity)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  let attemptKey = "";
  let attemptCreated = false;
  let providerInitiated = false;

  try {
    for (const field of FORBIDDEN_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(body, field)) {
        throw new SupportInitError(
          "TRUSTED_FIELD_REJECTED",
          `Field "${field}" is server-owned and must not be sent by the client`,
        );
      }
    }

    const method = str(body.method).toLowerCase();
    if (method !== "momo" && method !== "card") {
      throw new SupportInitError("UNSUPPORTED_METHOD", "Method must be momo or card");
    }

    const rawType = str(body.type) || "support";
    if (rawType !== "support" && rawType !== "gift") {
      throw new SupportInitError(
        "UNSUPPORTED_TYPE",
        "Guest initiation is only supported for support and gift payments",
      );
    }

    const creatorHandle = str(body.creatorHandle) || str(body.creatorId);
    if (!creatorHandle || !/^[A-Za-z0-9_.-]{1,100}$/.test(creatorHandle)) {
      throw new SupportInitError("INVALID_CREATOR", "Valid creatorHandle is required");
    }

    const creatorSnap = await adminDb.collection("creators").doc(creatorHandle).get();
    if (!creatorSnap.exists) {
      throw new SupportInitError("UNKNOWN_CREATOR", "Creator not found", 404);
    }
    const creator = (creatorSnap.data() || {}) as Record<string, unknown>;
    const creatorUid = str(creator.uid);
    if (!creatorUid) {
      throw new SupportInitError("UNKNOWN_CREATOR", "Creator record is missing its owner", 404);
    }

    const rawCurrency = (str(body.currency) || str(creator.currency)).toUpperCase();
    if (!rawCurrency) {
      throw new SupportInitError("MISSING_CURRENCY", "A currency is required");
    }
    if (!isCurrencyCode(rawCurrency)) {
      throw new SupportInitError("UNSUPPORTED_CURRENCY", `Unsupported currency: ${rawCurrency}`);
    }
    const currency = rawCurrency;

    const currencySnap = await adminDb
      .collection("currencies")
      .where("code", "==", currency)
      .limit(1)
      .get();
    const policy = currencySnap.empty
      ? undefined
      : (currencySnap.docs[0].data() as Record<string, unknown>);

    if (policy?.enabled === false) {
      throw new SupportInitError("CURRENCY_DISABLED", `${currency} payments are currently disabled`);
    }
    if (!policy && !LEGACY_ENABLED_CURRENCIES.includes(currency)) {
      throw new SupportInitError(
        "CURRENCY_NOT_CONFIGURED",
        `${currency} is not configured for payments`,
      );
    }

    try {
      assertMethodSupportsCurrency(method, currency);
    } catch {
      throw new SupportInitError(
        "UNSUPPORTED_METHOD",
        method === "momo"
          ? `Mobile Money cannot charge ${currency}. Use card payment instead.`
          : `Bank cards cannot charge ${currency}.`,
      );
    }

    const rawAmount = typeof body.amount === "number" ? body.amount : Number(body.amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      throw new SupportInitError("INVALID_AMOUNT", "amount must be a positive number");
    }
    try {
      fromMajor(currency, rawAmount);
    } catch {
      const places = getCurrencyDefinition(currency).minorUnit;
      throw new SupportInitError(
        "INVALID_AMOUNT",
        places === 0
          ? `amount must be a whole number of ${currency}`
          : `amount supports at most ${places} decimal places`,
      );
    }

    const amount = roundMoney(rawAmount, currency);
    const minSupport = num(policy?.minSupportAmount) > 0 ? num(policy?.minSupportAmount) : 1;
    const maxEnv = num(process.env[`MAX_SUPPORT_AMOUNT_${currency}`]);
    const maxSupport =
      maxEnv > 0
        ? maxEnv
        : (DEFAULT_MAX_SUPPORT_MAJOR[getCurrencyDefinition(currency).minorUnit] ?? 100_000);

    if (amount < minSupport) {
      throw new SupportInitError(
        "AMOUNT_OUT_OF_RANGE",
        `Minimum support amount is ${minSupport} ${currency}`,
      );
    }
    if (amount > maxSupport) {
      throw new SupportInitError(
        "AMOUNT_OUT_OF_RANGE",
        `Maximum support amount is ${maxSupport} ${currency}`,
      );
    }

    const momoPhone = method === "momo" ? normalizeMomoPhone(body.phone) : "";
    const chargeAmount = method === "momo" ? Math.round(amount) : amount;
    if (method === "momo" && (!Number.isFinite(chargeAmount) || chargeAmount < 100)) {
      throw new SupportInitError(
        "AMOUNT_OUT_OF_RANGE",
        "Minimum Mobile Money payment is 100 RWF",
      );
    }

    let includeReferral = false;
    let referralUid = "";
    let referralId = "";
    const creatorProfileSnap = await adminDb.collection("profiles").doc(creatorUid).get();
    const referralHandle = creatorProfileSnap.exists
      ? str(creatorProfileSnap.data()?.referralCreator)
      : "";
    if (referralHandle && referralHandle !== creatorHandle) {
      const refSnap = await adminDb.collection("creators").doc(referralHandle).get();
      const refUid = refSnap.exists ? str(refSnap.data()?.uid) : "";
      if (refUid && refUid !== creatorUid) {
        includeReferral = true;
        referralUid = refUid;
        referralId = referralHandle;
      }
    }

    const platformPct = includeReferral
      ? Number(process.env.NEXT_PUBLIC_PLATFORM_SHARE_WITH_REFERRAL || 0.09)
      : Number(process.env.NEXT_PUBLIC_PLATFORM_SHARE || 0.1);
    const creatorPct = Number(process.env.NEXT_PUBLIC_CREATOR_SHARE || 0.9);
    const referralPct = Number(process.env.NEXT_PUBLIC_REFERRAL_SHARE || 0.01);
    const processorPct = Number(process.env.PROCESSOR_FEE_PERCENT || 0);

    const platformFee = roundMoney(chargeAmount * platformPct, currency);
    const creatorEarnings = roundMoney(chargeAmount * creatorPct, currency);
    const referralEarnings = includeReferral ? roundMoney(chargeAmount * referralPct, currency) : 0;
    const processorCost = roundMoney(chargeAmount * (processorPct / 100), currency);

    const isAnonymous = !authResult || Boolean(body.anonymous);
    const effectiveUid = isAnonymous ? "anonymous" : authResult.uid;

    const rawIdempotency =
      str(request.headers.get("idempotency-key")) || str(body.idempotencyKey);
    if (rawIdempotency && !/^[A-Za-z0-9._:-]{8,128}$/.test(rawIdempotency)) {
      throw new SupportInitError(
        "INVALID_IDEMPOTENCY_KEY",
        "Idempotency-Key must be 8-128 characters (letters, numbers, . _ : -)",
      );
    }
    attemptKey = rawIdempotency || `auto_${crypto.randomUUID()}`;
    const requestHash = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          uid: effectiveUid,
          type: rawType,
          creatorHandle,
          currency,
          amount: chargeAmount,
        }),
      )
      .digest("hex");

    const attemptRef = adminDb.collection("paymentAttempts").doc(attemptKey);
    const nowIso = new Date().toISOString();
    try {
      await attemptRef.create({
        idempotencyKey: attemptKey,
        uid: effectiveUid,
        requestHash,
        type: rawType,
        creatorHandle,
        amount: chargeAmount,
        currency,
        status: "reserved",
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      attemptCreated = true;
    } catch {
      const existingSnap = await attemptRef.get();
      const existing = existingSnap.exists
        ? (existingSnap.data() as Record<string, unknown>)
        : null;
      if (!existing || str(existing.requestHash) !== requestHash) {
        throw new SupportInitError(
          "IDEMPOTENCY_KEY_REUSED",
          "This idempotency key was already used for a different payment",
          409,
        );
      }
      if (str(existing.ref)) {
        return NextResponse.json({
          ref: str(existing.ref),
          status: "pending",
          ...(str(existing.redirectUrl) ? { redirect_url: str(existing.redirectUrl) } : {}),
          ...(str(existing.merchantReference)
            ? { merchant_reference: str(existing.merchantReference) }
            : {}),
        });
      }
      throw new SupportInitError(
        "PAYMENT_IN_PROGRESS",
        "A payment with this idempotency key is already being processed",
        409,
      );
    }

    const guestToken = isAnonymous
      ? `${crypto.randomUUID()}-${crypto.randomUUID()}`
      : undefined;
    const guestTokenHash = guestToken
      ? crypto.createHash("sha256").update(guestToken, "utf8").digest("hex")
      : undefined;

    const rawBuyerEmail = isAnonymous
      ? ""
      : str(body.buyerEmail) || str(body.email) || str(authResult?.email);
    const rawBuyerName = isAnonymous
      ? ""
      : str(body.buyerName) ||
        [str(body.firstName), str(body.lastName)].filter(Boolean).join(" ");
    const message = typeof body.message === "string" ? body.message : "";

    const baseRetryPayload: Record<string, unknown> = {
      creatorHandle,
      type: rawType,
      currency,
      message,
      amount: chargeAmount,
      ...(momoPhone ? { phone: momoPhone } : {}),
      ...(isAnonymous ? { anonymous: true } : {}),
    };
    if (!isAnonymous) {
      if (rawBuyerEmail) baseRetryPayload.buyerEmail = rawBuyerEmail;
      if (rawBuyerName) baseRetryPayload.buyerName = rawBuyerName;
    }

    if (method === "momo") {
      const clientId = (process.env.PAYPACK_CLIENT_ID || "").trim();
      const clientSecret = (process.env.PAYPACK_CLIENT_SECRET || "").trim();
      if (!clientId || !clientSecret) {
        throw new SupportInitError(
          "PROVIDER_CONFIG_ERROR",
          "Mobile Money is temporarily unavailable",
          502,
        );
      }

      const authRes = await fetch("https://payments.paypack.rw/api/auth/agents/authorize", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
      });
      if (!authRes.ok) {
        throw new SupportInitError("PROVIDER_AUTH_FAILED", "Paypack authentication failed", 502);
      }
      const authJson = (await authRes.json().catch(() => ({}))) as { access?: string };
      if (!authJson.access) {
        throw new SupportInitError(
          "PROVIDER_AUTH_FAILED",
          "Paypack authentication did not return an access token",
          502,
        );
      }

      const payRes = await fetch("https://payments.paypack.rw/api/transactions/cashin", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authJson.access}`,
          "X-Webhook-Mode": "production",
        },
        body: JSON.stringify({ amount: chargeAmount, number: momoPhone }),
      });
      const payData = (await payRes.json().catch(() => ({}))) as { ref?: string };
      if (!payRes.ok || !payData.ref) {
        throw new SupportInitError(
          "PROVIDER_INITIATION_FAILED",
          "Payment failed to initiate with Paypack. Check the phone number and try again.",
          502,
        );
      }

      providerInitiated = true;
      const now = new Date().toISOString();
      await adminDb.collection("transactions").doc(payData.ref).set({
        ref: payData.ref,
        amount: chargeAmount,
        currency,
        phone: momoPhone,
        creatorId: creatorHandle,
        creatorHandle,
        creatorUid,
        supporterId: effectiveUid,
        buyerId: effectiveUid,
        ...(isAnonymous ? { anonymous: true } : {}),
        ...(guestTokenHash ? { guestTokenHash } : {}),
        ...(rawBuyerEmail ? { buyerEmail: rawBuyerEmail } : {}),
        ...(rawBuyerName ? { buyerName: rawBuyerName, supporterName: rawBuyerName } : {}),
        includeReferral,
        referralUid,
        referralId,
        status: "pending",
        message,
        type: rawType,
        paymentMethod: "momo",
        paymentProvider: "paypack",
        providerRef: payData.ref,
        idempotencyKey: attemptKey,
        platformFee,
        creatorEarnings,
        referralEarnings,
        processorCost,
        createdAt: now,
        initiatedAt: now,
        updatedAt: now,
        initiatedBy: effectiveUid,
        retryPayload: baseRetryPayload,
      });

      await attemptRef
        .set({ ref: payData.ref, status: "initiated", updatedAt: now }, { merge: true })
        .catch(() => {});

      return NextResponse.json({
        ref: payData.ref,
        status: "pending",
        ...(guestToken ? { guestToken } : {}),
      });
    }

    // Card (Pesapal)
    const pesapalUrl = (process.env.PESAPAL_URL || "").trim().replace(/\/+$/, "");
    const consumerKey = (process.env.PESAPAL_CONSUMER_KEY || "").trim();
    const consumerSecret = (process.env.PESAPAL_CONSUMER_SECRET || "").trim();
    const fallbackIpnId = (process.env.PESAPAL_IPN_ID || "").trim();
    const paymentsWorkerUrl = (process.env.NEXT_PUBLIC_PAYMENTS_WORKER_URL || "")
      .trim()
      .replace(/\/+$/, "");

    if (!pesapalUrl || !consumerKey || !consumerSecret) {
      throw new SupportInitError(
        "PROVIDER_CONFIG_ERROR",
        "Card payments are temporarily unavailable",
        502,
      );
    }

    const tokenRes = await fetch(`${pesapalUrl}/api/Auth/RequestToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        consumer_key: consumerKey,
        consumer_secret: consumerSecret,
      }),
    });
    const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
      token?: string;
      error?: { message?: string };
    };
    if (!tokenRes.ok || tokenJson.error || !tokenJson.token) {
      throw new SupportInitError("PROVIDER_AUTH_FAILED", "Pesapal authentication failed", 502);
    }

    let notificationId = "";
    if (paymentsWorkerUrl && paymentsWorkerUrl.startsWith("https://")) {
      try {
        const ipnRes = await fetch(`${pesapalUrl}/api/URLSetup/RegisterIPN`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokenJson.token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            url: `${paymentsWorkerUrl}/api/payments/webhooks/pesapal`,
            ipn_notification_type: "POST",
          }),
        });
        const ipnJson = (await ipnRes.json().catch(() => ({}))) as { ipn_id?: string };
        if (ipnRes.ok && str(ipnJson.ipn_id)) {
          notificationId = str(ipnJson.ipn_id);
        }
      } catch {
        // fallback below
      }
    }
    if (!notificationId) notificationId = fallbackIpnId;
    if (!notificationId) {
      throw new SupportInitError("PROVIDER_IPN_FAILED", "Card payment setup failed", 502);
    }

    const merchantRef = `AGS-CARD-${crypto.randomUUID()}`;
    const callbackBaseUrl = resolveCallbackBaseUrl(request.headers.get("origin"));
    const billingEmail = isAnonymous
      ? "anonymous@agaseke.me"
      : rawBuyerEmail || "support@agaseke.com";
    const nameParts = rawBuyerName.split(/\s+/).filter(Boolean);
    const firstName = isAnonymous ? "Anonymous" : str(body.firstName) || nameParts[0] || "Supporter";
    const lastName = isAnonymous
      ? "Supporter"
      : str(body.lastName) || (nameParts.length > 1 ? nameParts.slice(1).join(" ") : "Agaseke");

    const submitRes = await fetch(`${pesapalUrl}/api/Transactions/SubmitOrderRequest`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenJson.token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        id: merchantRef,
        currency,
        amount: chargeAmount,
        description: `${rawType === "gift" ? "Gift" : "Support"} for ${creatorHandle}`.slice(0, 100),
        callback_url: `${callbackBaseUrl}/payment`,
        notification_id: notificationId,
        billing_address: {
          email_address: billingEmail,
          first_name: firstName,
          last_name: lastName,
          country_code: "RW",
        },
      }),
    });

    const submitJson = (await submitRes.json().catch(() => ({}))) as {
      redirect_url?: string;
      order_tracking_id?: string;
      error?: { message?: string };
    };
    if (
      !submitRes.ok ||
      submitJson.error ||
      !submitJson.redirect_url ||
      !isSafeHttpsUrl(submitJson.redirect_url)
    ) {
      throw new SupportInitError(
        "PROVIDER_INITIATION_FAILED",
        "Card payment could not be initiated",
        502,
      );
    }

    providerInitiated = true;
    const now = new Date().toISOString();
    await adminDb.collection("transactions").doc(merchantRef).set({
      ref: merchantRef,
      orderTrackingId: submitJson.order_tracking_id || "",
      redirectUrl: submitJson.redirect_url,
      redirectUrlGeneratedAt: now,
      amount: chargeAmount,
      currency,
      creatorId: creatorHandle,
      creatorHandle,
      creatorUid,
      supporterId: effectiveUid,
      buyerId: effectiveUid,
      ...(isAnonymous ? { anonymous: true } : {}),
      ...(guestTokenHash ? { guestTokenHash } : {}),
      ...(!isAnonymous && rawBuyerEmail ? { buyerEmail: rawBuyerEmail } : {}),
      ...(!isAnonymous && rawBuyerName
        ? { buyerName: rawBuyerName, supporterName: rawBuyerName }
        : {}),
      includeReferral,
      referralUid,
      referralId,
      status: "pending",
      message,
      type: rawType,
      paymentMethod: "card",
      paymentProvider: "pesapal",
      providerRef: merchantRef,
      idempotencyKey: attemptKey,
      platformFee,
      creatorEarnings,
      referralEarnings,
      processorCost,
      createdAt: now,
      initiatedAt: now,
      updatedAt: now,
      initiatedBy: effectiveUid,
      retryPayload: baseRetryPayload,
    });

    await attemptRef
      .set(
        {
          ref: merchantRef,
          redirectUrl: submitJson.redirect_url,
          merchantReference: merchantRef,
          status: "initiated",
          updatedAt: now,
        },
        { merge: true },
      )
      .catch(() => {});

    return NextResponse.json({
      redirect_url: submitJson.redirect_url,
      ref: merchantRef,
      merchant_reference: merchantRef,
      status: "pending",
      ...(guestToken ? { guestToken } : {}),
    });
  } catch (err) {
    if (attemptCreated && !providerInitiated && attemptKey) {
      await adminDb
        .collection("paymentAttempts")
        .doc(attemptKey)
        .set(
          {
            status: "failed",
            error: err instanceof Error ? err.message.slice(0, 500) : "Error",
            updatedAt: new Date().toISOString(),
          },
          { merge: true },
        )
        .catch(() => {});
    }

    if (err instanceof SupportInitError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    console.error("Support initiate fallback failed:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
