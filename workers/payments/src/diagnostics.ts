import type { Env } from "./types";
import {
  convertFromFields,
  firestoreGet,
  firestoreQuery,
} from "./firestore";
import {
  verifyPaypackEvent,
  verifyPaypackSignature,
} from "./services/webhookVerify";

export type PaymentsConfigStatus = "ok" | "missing" | "invalid" | "defaulted";
export type PaymentsConfigCategory =
  | "paypack"
  | "pesapal"
  | "firebase"
  | "routing"
  | "security";

export interface PaymentsConfigCheck {
  key: string;
  label: string;
  category: PaymentsConfigCategory;
  required: boolean;
  status: PaymentsConfigStatus;
  summary: string;
}

export interface PaymentsConfigReport {
  summary: {
    ok: boolean;
    total: number;
    okCount: number;
    missingRequired: number;
    invalidCount: number;
    warningCount: number;
  };
  checks: PaymentsConfigCheck[];
}

export interface ProviderProbeResult {
  ok: boolean;
  status: "ok" | "error";
  httpStatus: number | null;
  latencyMs: number;
  stage: "config" | "auth" | "network" | null;
  error: string | null;
  hint: string | null;
  token?: string | null;
}

export interface WebhookSelfTestResult {
  ok: boolean;
  secretConfigured: boolean;
  paypackWebhookUrl: string;
  pesapalWebhookUrl: string;
  signatureVerified: boolean;
  eventVerified: boolean;
  error: string | null;
  hint: string | null;
}

export interface TransactionTraceResult {
  found: boolean;
  docId: string | null;
  ref: string;
  status: string | null;
  type: string | null;
  paymentMethod: string | null;
  amount: number | null;
  currency: string | null;
  creatorId: string | null;
  createdAt: string | null;
  creditMarkerExists: boolean;
  dispatchStatus: string | null;
  dispatchError: string | null;
  paypackStatus: string | null;
  paypackHttpStatus: number | null;
  paypackError: string | null;
}

function sanitizeText(raw: string, maxLen = 280): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
    .replace(/-----BEGIN[^-]+-----[\s\S]*?-----END[^-]+-----/g, "[private-key]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function isValidHttpUrl(val: string): boolean {
  try {
    const u = new URL(val);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function isValidEmail(val: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
}

export async function isAdminUser(uid: string, env: Env): Promise<boolean> {
  if (!uid) return false;
  try {
    const doc = await firestoreGet(env, `profiles/${uid}`);
    if (!doc?.fields) return false;
    const data = convertFromFields(doc.fields);
    return data.isAdmin === true;
  } catch {
    return false;
  }
}

export function getWebhookUrls(env: Partial<Env>): {
  paypack: string;
  pesapal: string;
} {
  const base =
    (env.PAYMENTS_WORKER_URL || "").trim().replace(/\/+$/, "") ||
    "https://payments.api.agaseke.me";
  return {
    paypack: `${base}/api/payments/webhooks/paypack`,
    pesapal: `${base}/api/payments/webhooks/pesapal`,
  };
}

export function inspectPaymentsConfig(env: Partial<Env>): PaymentsConfigReport {
  const checks: PaymentsConfigCheck[] = [];

  const paypackClientId = (env.PAYPACK_CLIENT_ID || "").trim();
  checks.push({
    key: "PAYPACK_CLIENT_ID",
    label: "Paypack Client ID",
    category: "paypack",
    required: true,
    status: !paypackClientId ? "missing" : paypackClientId.length < 6 ? "invalid" : "ok",
    summary: !paypackClientId
      ? "Missing PAYPACK_CLIENT_ID — Mobile Money (MTN/Airtel) cannot authenticate."
      : paypackClientId.length < 6
        ? "PAYPACK_CLIENT_ID looks too short."
        : "Configured (redacted).",
  });

  const paypackClientSecret = (env.PAYPACK_CLIENT_SECRET || "").trim();
  checks.push({
    key: "PAYPACK_CLIENT_SECRET",
    label: "Paypack Client Secret",
    category: "paypack",
    required: true,
    status: !paypackClientSecret
      ? "missing"
      : paypackClientSecret.length < 10
        ? "invalid"
        : "ok",
    summary: !paypackClientSecret
      ? "Missing PAYPACK_CLIENT_SECRET — Mobile Money cashin requests will fail."
      : paypackClientSecret.length < 10
        ? "PAYPACK_CLIENT_SECRET looks too short."
        : "Configured (secret redacted).",
  });

  const paypackWebhookSecret = (env.PAYPACK_WEBHOOK_SECRET || "").trim();
  checks.push({
    key: "PAYPACK_WEBHOOK_SECRET",
    label: "Paypack Webhook Secret",
    category: "paypack",
    required: true,
    status: !paypackWebhookSecret
      ? "missing"
      : paypackWebhookSecret.length < 8
        ? "invalid"
        : "ok",
    summary: !paypackWebhookSecret
      ? "Missing PAYPACK_WEBHOOK_SECRET — incoming Paypack webhooks will fail HMAC verification (HTTP 401)."
      : paypackWebhookSecret.length < 8
        ? "PAYPACK_WEBHOOK_SECRET is unexpectedly short."
        : "Configured (HMAC-SHA256 webhook signature active).",
  });

  const pesapalUrl = (env.PESAPAL_URL || "").trim();
  checks.push({
    key: "PESAPAL_URL",
    label: "Pesapal Base URL",
    category: "pesapal",
    required: true,
    status: !pesapalUrl ? "missing" : isValidHttpUrl(pesapalUrl) ? "ok" : "invalid",
    summary: !pesapalUrl
      ? "Missing PESAPAL_URL — card checkouts and IPN status lookups will fail."
      : isValidHttpUrl(pesapalUrl)
        ? `Configured: ${pesapalUrl}`
        : `Invalid URL "${pesapalUrl}".`,
  });

  const pesapalKey = (env.PESAPAL_CONSUMER_KEY || "").trim();
  checks.push({
    key: "PESAPAL_CONSUMER_KEY",
    label: "Pesapal Consumer Key",
    category: "pesapal",
    required: true,
    status: !pesapalKey ? "missing" : pesapalKey.length < 8 ? "invalid" : "ok",
    summary: !pesapalKey
      ? "Missing PESAPAL_CONSUMER_KEY — card payments cannot authenticate."
      : pesapalKey.length < 8
        ? "PESAPAL_CONSUMER_KEY looks too short."
        : "Configured (redacted).",
  });

  const pesapalSecret = (env.PESAPAL_CONSUMER_SECRET || "").trim();
  checks.push({
    key: "PESAPAL_CONSUMER_SECRET",
    label: "Pesapal Consumer Secret",
    category: "pesapal",
    required: true,
    status: !pesapalSecret ? "missing" : pesapalSecret.length < 8 ? "invalid" : "ok",
    summary: !pesapalSecret
      ? "Missing PESAPAL_CONSUMER_SECRET — card payments cannot authenticate."
      : pesapalSecret.length < 8
        ? "PESAPAL_CONSUMER_SECRET looks too short."
        : "Configured (secret redacted).",
  });

  const pesapalIpnId = (env.PESAPAL_IPN_ID || "").trim();
  checks.push({
    key: "PESAPAL_IPN_ID",
    label: "Pesapal Fallback IPN ID",
    category: "pesapal",
    required: false,
    status: pesapalIpnId ? "ok" : "defaulted",
    summary: pesapalIpnId
      ? "Configured fallback IPN ID if dynamic IPN registration fails."
      : "Not set; relies on dynamic IPN registration during card checkout.",
  });

  const fbProjectId = (env.FIREBASE_PROJECT_ID || "").trim();
  checks.push({
    key: "FIREBASE_PROJECT_ID",
    label: "Firebase Project ID",
    category: "firebase",
    required: true,
    status: fbProjectId ? "ok" : "missing",
    summary: fbProjectId
      ? `Configured: ${fbProjectId}`
      : "Missing FIREBASE_PROJECT_ID.",
  });

  const fbApiKey = (env.FIREBASE_API_KEY || "").trim();
  checks.push({
    key: "FIREBASE_API_KEY",
    label: "Firebase Web API Key",
    category: "firebase",
    required: true,
    status: !fbApiKey ? "missing" : fbApiKey.length < 20 ? "invalid" : "ok",
    summary: !fbApiKey
      ? "Missing FIREBASE_API_KEY."
      : fbApiKey.length < 20
        ? "Format looks too short for a Firebase API key."
        : "Configured (redacted).",
  });

  const fbClientEmail = (env.FIREBASE_CLIENT_EMAIL || "").trim();
  checks.push({
    key: "FIREBASE_CLIENT_EMAIL",
    label: "Firebase Service Account Email",
    category: "firebase",
    required: true,
    status: !fbClientEmail
      ? "missing"
      : isValidEmail(fbClientEmail)
        ? "ok"
        : "invalid",
    summary: !fbClientEmail
      ? "Missing FIREBASE_CLIENT_EMAIL."
      : isValidEmail(fbClientEmail)
        ? "Configured (service account email redacted)."
        : "Invalid email format in FIREBASE_CLIENT_EMAIL.",
  });

  const fbPrivateKey = (env.FIREBASE_PRIVATE_KEY || "").trim();
  const normalizedPem = fbPrivateKey.replace(/\\n/g, "\n");
  const hasPem =
    normalizedPem.includes("PRIVATE KEY") ||
    /^[A-Za-z0-9+/=\s]{200,}$/.test(normalizedPem);
  checks.push({
    key: "FIREBASE_PRIVATE_KEY",
    label: "Firebase Private Key",
    category: "firebase",
    required: true,
    status: !fbPrivateKey ? "missing" : hasPem ? "ok" : "invalid",
    summary: !fbPrivateKey
      ? "Missing FIREBASE_PRIVATE_KEY — cannot read or write transactions."
      : hasPem
        ? "Configured (PEM private key redacted)."
        : "Invalid PEM / PKCS8 private key format.",
  });

  const internalSecret = (env.INTERNAL_AUTH_SECRET || "").trim();
  checks.push({
    key: "INTERNAL_AUTH_SECRET",
    label: "Internal Auth Secret",
    category: "security",
    required: true,
    status: !internalSecret ? "missing" : internalSecret.length < 12 ? "invalid" : "ok",
    summary: !internalSecret
      ? "Missing INTERNAL_AUTH_SECRET — domain callbacks (support, store, bookings, community) will fail with 401."
      : internalSecret.length < 12
        ? "Secret is shorter than 12 characters."
        : "Configured (secret redacted).",
  });

  const appUrl = (env.APP_URL || "").trim();
  checks.push({
    key: "APP_URL",
    label: "App Base URL",
    category: "routing",
    required: true,
    status: !appUrl ? "missing" : isValidHttpUrl(appUrl) ? "ok" : "invalid",
    summary: !appUrl
      ? "Missing APP_URL — card payment redirects need the frontend origin."
      : isValidHttpUrl(appUrl)
        ? `Configured: ${appUrl}`
        : `Invalid URL "${appUrl}".`,
  });

  const workerRouteChecks: Array<{ key: keyof Env; label: string }> = [
    { key: "PAYMENTS_WORKER_URL", label: "Payments Worker Public URL" },
    { key: "SUPPORT_WORKER_URL", label: "Support Callback Worker URL" },
    { key: "STORE_WORKER_URL", label: "Store Callback Worker URL" },
    { key: "BOOKINGS_WORKER_URL", label: "Bookings Callback Worker URL" },
    { key: "COMMUNITY_WORKER_URL", label: "Community Callback Worker URL" },
  ];

  for (const item of workerRouteChecks) {
    const val = String(env[item.key] || "").trim();
    checks.push({
      key: String(item.key),
      label: item.label,
      category: "routing",
      required: true,
      status: !val ? "missing" : isValidHttpUrl(val) ? "ok" : "invalid",
      summary: !val
        ? `Missing ${String(item.key)} — payment callbacks cannot reach this worker.`
        : isValidHttpUrl(val)
          ? `Configured: ${val}`
          : `Invalid URL "${val}".`,
    });
  }

  const missingRequired = checks.filter(
    (c) => c.required && c.status === "missing",
  ).length;
  const invalidCount = checks.filter((c) => c.status === "invalid").length;
  const warningCount = checks.filter(
    (c) => c.status === "defaulted" || (!c.required && c.status === "missing"),
  ).length;
  const okCount = checks.filter((c) => c.status === "ok").length;

  return {
    summary: {
      ok: missingRequired === 0 && invalidCount === 0,
      total: checks.length,
      okCount,
      missingRequired,
      invalidCount,
      warningCount,
    },
    checks,
  };
}

export async function probePaypackAuth(
  env: Partial<Env>,
  includeToken = false,
): Promise<ProviderProbeResult> {
  const startedAt = Date.now();
  const clientId = (env.PAYPACK_CLIENT_ID || "").trim();
  const clientSecret = (env.PAYPACK_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) {
    return {
      ok: false,
      status: "error",
      httpStatus: null,
      latencyMs: Date.now() - startedAt,
      stage: "config",
      error: "Missing PAYPACK_CLIENT_ID or PAYPACK_CLIENT_SECRET.",
      hint: "Add PAYPACK_CLIENT_ID and PAYPACK_CLIENT_SECRET to agaseke-payments secrets.",
    };
  }

  try {
    const res = await fetch(
      "https://payments.paypack.rw/api/auth/agents/authorize",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
        }),
        signal: AbortSignal.timeout(7000),
      },
    );
    const latencyMs = Date.now() - startedAt;
    const rawText = await res.text().catch(() => "");
    let parsed: { access?: string; message?: string; error?: string } = {};
    try {
      parsed = JSON.parse(rawText) as typeof parsed;
    } catch {
      // keep rawText fallback
    }

    if (!res.ok || !parsed.access) {
      const detail =
        parsed.message || parsed.error || rawText || `HTTP ${res.status}`;
      return {
        ok: false,
        status: "error",
        httpStatus: res.status,
        latencyMs,
        stage: "auth",
        error: sanitizeText(`Paypack auth failed (${res.status}): ${detail}`),
        hint: "Verify PAYPACK_CLIENT_ID and PAYPACK_CLIENT_SECRET match your Paypack agent credentials.",
      };
    }

    return {
      ok: true,
      status: "ok",
      httpStatus: res.status,
      latencyMs,
      stage: null,
      error: null,
      hint: null,
      ...(includeToken ? { token: parsed.access } : {}),
    };
  } catch (err: unknown) {
    return {
      ok: false,
      status: "error",
      httpStatus: null,
      latencyMs: Date.now() - startedAt,
      stage: "network",
      error: sanitizeText(
        err instanceof Error ? err.message : "Failed to reach Paypack API",
      ),
      hint: "Check outbound connectivity to https://payments.paypack.rw.",
    };
  }
}

export async function probePesapalAuth(
  env: Partial<Env>,
): Promise<ProviderProbeResult> {
  const startedAt = Date.now();
  const baseUrl = (env.PESAPAL_URL || "").trim().replace(/\/+$/, "");
  const consumerKey = (env.PESAPAL_CONSUMER_KEY || "").trim();
  const consumerSecret = (env.PESAPAL_CONSUMER_SECRET || "").trim();
  if (!baseUrl || !consumerKey || !consumerSecret) {
    return {
      ok: false,
      status: "error",
      httpStatus: null,
      latencyMs: Date.now() - startedAt,
      stage: "config",
      error: "Missing PESAPAL_URL, PESAPAL_CONSUMER_KEY, or PESAPAL_CONSUMER_SECRET.",
      hint: "Configure Pesapal URL and API credentials on agaseke-payments.",
    };
  }

  try {
    const res = await fetch(`${baseUrl}/api/Auth/RequestToken`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        consumer_key: consumerKey,
        consumer_secret: consumerSecret,
      }),
      signal: AbortSignal.timeout(7000),
    });
    const latencyMs = Date.now() - startedAt;
    const rawText = await res.text().catch(() => "");
    let parsed: {
      token?: string;
      message?: string;
      error?: { message?: string; code?: string };
    } = {};
    try {
      parsed = JSON.parse(rawText) as typeof parsed;
    } catch {
      // keep rawText fallback
    }

    if (!res.ok || parsed.error || !parsed.token) {
      const detail =
        parsed.error?.message ||
        parsed.error?.code ||
        parsed.message ||
        rawText ||
        `HTTP ${res.status}`;
      return {
        ok: false,
        status: "error",
        httpStatus: res.status,
        latencyMs,
        stage: "auth",
        error: sanitizeText(`Pesapal auth failed (${res.status}): ${detail}`),
        hint: "Verify PESAPAL_URL, PESAPAL_CONSUMER_KEY, and PESAPAL_CONSUMER_SECRET.",
      };
    }

    return {
      ok: true,
      status: "ok",
      httpStatus: res.status,
      latencyMs,
      stage: null,
      error: null,
      hint: null,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      status: "error",
      httpStatus: null,
      latencyMs: Date.now() - startedAt,
      stage: "network",
      error: sanitizeText(
        err instanceof Error ? err.message : "Failed to reach Pesapal API",
      ),
      hint: "Verify PESAPAL_URL is valid and reachable.",
    };
  }
}

export async function testPaypackWebhookHmac(
  env: Partial<Env>,
): Promise<WebhookSelfTestResult> {
  const urls = getWebhookUrls(env);
  const secret = (env.PAYPACK_WEBHOOK_SECRET || "").trim();
  if (!secret) {
    return {
      ok: false,
      secretConfigured: false,
      paypackWebhookUrl: urls.paypack,
      pesapalWebhookUrl: urls.pesapal,
      signatureVerified: false,
      eventVerified: false,
      error: "PAYPACK_WEBHOOK_SECRET is missing.",
      hint: "Set PAYPACK_WEBHOOK_SECRET to the exact webhook secret configured in your Paypack dashboard.",
    };
  }

  try {
    const samplePayload = JSON.stringify({
      event_id: "diag-test-event",
      event_kind: "transaction:processed",
      data: {
        ref: "diag-test-ref",
        kind: "CASHIN",
        amount: 1000,
        status: "successful",
      },
    });
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const digest = await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(samplePayload),
    );
    let binary = "";
    for (const byte of new Uint8Array(digest)) {
      binary += String.fromCharCode(byte);
    }
    const signature = btoa(binary);
    const signatureVerified = await verifyPaypackSignature(
      samplePayload,
      secret,
      signature,
    );

    const parsed = verifyPaypackEvent(
      { ref: "diag-test-ref", status: "successful", amount: 1000 },
      { ref: "diag-test-ref", amount: 1000, currency: "RWF" },
    );
    const eventVerified = parsed.state === "successful" && parsed.currency === "RWF";

    return {
      ok: signatureVerified && eventVerified,
      secretConfigured: true,
      paypackWebhookUrl: urls.paypack,
      pesapalWebhookUrl: urls.pesapal,
      signatureVerified,
      eventVerified,
      error: null,
      hint: null,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      secretConfigured: true,
      paypackWebhookUrl: urls.paypack,
      pesapalWebhookUrl: urls.pesapal,
      signatureVerified: false,
      eventVerified: false,
      error: sanitizeText(
        err instanceof Error ? err.message : "Webhook self-test failed",
      ),
      hint: "Ensure PAYPACK_WEBHOOK_SECRET is valid and redeploy agaseke-payments.",
    };
  }
}

export async function inspectTransactionRef(
  env: Env,
  rawRef: string,
  paypackToken?: string | null,
): Promise<TransactionTraceResult> {
  const txRef = rawRef.trim();
  const safeRef = txRef.replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 400);

  let docId: string | null = null;
  let txData: Record<string, unknown> | null = null;

  const docs = await firestoreQuery(
    env,
    "transactions",
    "ref",
    { stringValue: txRef },
    1,
  ).catch(() => []);
  if (docs.length > 0) {
    const parts = docs[0].name.split("/");
    docId = parts[parts.length - 1];
    txData = convertFromFields(docs[0].fields);
  } else {
    const byId = await firestoreGet(env, `transactions/${txRef}`).catch(() => null);
    if (byId?.fields) {
      docId = txRef;
      txData = convertFromFields(byId.fields);
    }
  }

  const [creditDoc, dispatchDoc] = await Promise.all([
    firestoreGet(env, `paymentCredits/${safeRef}`).catch(() => null),
    firestoreGet(env, `paymentDispatches/${safeRef}`).catch(() => null),
  ]);

  const dispatchData = dispatchDoc?.fields
    ? convertFromFields(dispatchDoc.fields)
    : null;

  let paypackStatus: string | null = null;
  let paypackHttpStatus: number | null = null;
  let paypackError: string | null = null;

  if (paypackToken && !txRef.startsWith("AGS-CARD-")) {
    try {
      const res = await fetch(
        `https://payments.paypack.rw/api/transactions/find/${encodeURIComponent(txRef)}`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${paypackToken}`,
          },
          signal: AbortSignal.timeout(6000),
        },
      );
      paypackHttpStatus = res.status;
      const bodyText = await res.text().catch(() => "");
      if (res.ok) {
        try {
          const parsed = JSON.parse(bodyText) as {
            status?: string;
            data?: { status?: string };
          };
          paypackStatus =
            parsed.status || parsed.data?.status || "found";
        } catch {
          paypackStatus = "found";
        }
      } else {
        paypackError = sanitizeText(bodyText || `Paypack returned HTTP ${res.status}`);
      }
    } catch (err: unknown) {
      paypackError = sanitizeText(
        err instanceof Error ? err.message : "Failed to query Paypack",
      );
    }
  }

  return {
    found: Boolean(txData),
    docId,
    ref: txRef,
    status: txData ? String(txData.status || "pending") : null,
    type: txData ? String(txData.type || "support") : null,
    paymentMethod: txData ? String(txData.paymentMethod || "momo") : null,
    amount: txData && Number.isFinite(Number(txData.amount)) ? Number(txData.amount) : null,
    currency: txData?.currency ? String(txData.currency) : null,
    creatorId: txData?.creatorId ? String(txData.creatorId) : null,
    createdAt: txData?.createdAt ? String(txData.createdAt) : null,
    creditMarkerExists: Boolean(creditDoc?.fields),
    dispatchStatus: dispatchData?.status ? String(dispatchData.status) : null,
    dispatchError: dispatchData?.lastError ? sanitizeText(String(dispatchData.lastError)) : null,
    paypackStatus,
    paypackHttpStatus,
    paypackError,
  };
}
