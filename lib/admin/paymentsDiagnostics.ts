import { isCloudflareWafBlock } from "./commsDiagnostics";

export type PaymentsConfigStatus = "ok" | "missing" | "invalid" | "defaulted";
export type PaymentsConfigCategory =
  | "paypack"
  | "pesapal"
  | "firebase"
  | "routing"
  | "security"
  | "app";

export interface PaymentsConfigCheck {
  key: string;
  label: string;
  category: PaymentsConfigCategory;
  required: boolean;
  status: PaymentsConfigStatus;
  summary: string;
}

export interface PaymentsProviderProbe {
  ok: boolean;
  status: "ok" | "error";
  httpStatus: number | null;
  latencyMs: number;
  stage: string | null;
  error: string | null;
  hint: string | null;
}

export interface PaymentsWebhookSelfTest {
  ok: boolean;
  secretConfigured: boolean;
  paypackWebhookUrl: string;
  pesapalWebhookUrl: string;
  signatureVerified: boolean;
  eventVerified: boolean;
  error: string | null;
  hint: string | null;
}

export interface PaymentsFirestoreHealth {
  ok: boolean;
  latencyMs: number;
  httpStatus: number | null;
  stage?: string;
  error?: string;
}

export interface PaymentsWorkerProbeResult {
  workerUrl: string;
  workerReachable: boolean;
  diagnosticsDeployed: boolean;
  status: "ok" | "degraded" | "unreachable" | "unverified";
  httpStatus: number | null;
  stage: string | null;
  wafBlocked: boolean;
  latencyMs: number;
  error: string | null;
  hint: string | null;
  checkedAt: string;
  webhookUrls: {
    paypack: string;
    pesapal: string;
  };
  environment: {
    summary: {
      ok: boolean;
      total: number;
      okCount: number;
      missingRequired: number;
      invalidCount: number;
      warningCount: number;
    };
    checks: PaymentsConfigCheck[];
  } | null;
  firestore: PaymentsFirestoreHealth | null;
  paypack: PaymentsProviderProbe | null;
  pesapal: PaymentsProviderProbe | null;
  webhookSelfTest: PaymentsWebhookSelfTest | null;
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

export interface RecentPaymentError {
  id: string;
  source: "activityLogs" | "paymentDispatches";
  level: string;
  ref: string;
  message: string;
  error: string;
  createdAt: string | null;
}

export interface PaymentsDiagnosticsReport {
  checkedAt: string;
  worker: PaymentsWorkerProbeResult;
  appEnvChecks: PaymentsConfigCheck[];
  recentErrors: RecentPaymentError[];
}

export interface PaymentsLiveTestResult {
  ok: boolean;
  httpStatus: number | null;
  wafBlocked: boolean;
  diagnosticsDeployed: boolean;
  checkedAt: string;
  paypack: PaymentsProviderProbe | null;
  pesapal: PaymentsProviderProbe | null;
  webhookSelfTest: PaymentsWebhookSelfTest | null;
  transaction: TransactionTraceResult | null;
  error: string | null;
  hint: string | null;
}

export function getPaymentsWorkerUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const raw =
    (env.NEXT_PUBLIC_PAYMENTS_WORKER_URL || "").trim() ||
    "https://payments.api.agaseke.me";
  return raw.replace(/\/+$/, "");
}

export function sanitizePaymentsMessage(raw: string, maxLen = 280): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
    .replace(/-----BEGIN[^-]+-----[\s\S]*?-----END[^-]+-----/g, "[private-key]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function getAppPaymentsEnvChecks(
  env: Record<string, string | undefined> = process.env,
): PaymentsConfigCheck[] {
  const workerUrl = (env.NEXT_PUBLIC_PAYMENTS_WORKER_URL || "").trim();
  let urlStatus: PaymentsConfigStatus = "defaulted";
  let urlSummary = "Not set in Next.js env; defaulting to https://payments.api.agaseke.me.";
  if (workerUrl) {
    if (/localhost|127\.0\.0\.1/i.test(workerUrl)) {
      urlStatus = "invalid";
      urlSummary = `Points to local dev URL (${workerUrl}); update for deployed environments.`;
    } else {
      urlStatus = "ok";
      urlSummary = `Configured: ${workerUrl}`;
    }
  }

  const internalSecret = (env.INTERNAL_AUTH_SECRET || "").trim();
  return [
    {
      key: "NEXT_PUBLIC_PAYMENTS_WORKER_URL",
      label: "Next.js Payments Worker URL",
      category: "app",
      required: false,
      status: urlStatus,
      summary: urlSummary,
    },
    {
      key: "INTERNAL_AUTH_SECRET",
      label: "Next.js Internal Auth Secret",
      category: "security",
      required: true,
      status: !internalSecret ? "missing" : internalSecret.length < 12 ? "invalid" : "ok",
      summary: !internalSecret
        ? "Missing in Next.js server environment — server routes cannot authenticate internal worker calls."
        : internalSecret.length < 12
          ? "Configured on Next.js server, but shorter than 12 characters."
          : "Configured on Next.js server (secret redacted).",
    },
  ];
}

export async function probePaymentsWorkerDiagnostics(options: {
  workerUrl?: string;
  internalAuthSecret?: string;
  authorizationHeader?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
} = {}): Promise<PaymentsWorkerProbeResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const workerUrl = (options.workerUrl || getPaymentsWorkerUrl()).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 9000;
  const checkedAt = new Date().toISOString();
  const startedAt = Date.now();
  const defaultWebhookUrls = {
    paypack: `${workerUrl}/api/payments/webhooks/paypack`,
    pesapal: `${workerUrl}/api/payments/webhooks/pesapal`,
  };

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (typeof window === "undefined") {
    headers["User-Agent"] = "Agaseke-Admin-Diagnostics/1.0";
  }
  if (options.internalAuthSecret?.trim()) {
    headers["X-Internal-Auth"] = options.internalAuthSecret.trim();
  }
  if (options.authorizationHeader?.trim()) {
    headers.Authorization = options.authorizationHeader.trim();
  }

  try {
    const res = await fetchImpl(`${workerUrl}/health?check=payments`, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    const latencyMs = Date.now() - startedAt;
    const rawText = await res.text();
    let payload: Record<string, unknown> | null = null;
    try {
      payload = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      payload = null;
    }

    if (payload && payload.environment && payload.firestore) {
      const envObj = payload.environment as PaymentsWorkerProbeResult["environment"];
      const fsObj = payload.firestore as PaymentsFirestoreHealth;
      const paypackObj = (payload.paypack as PaymentsProviderProbe | undefined) || null;
      const pesapalObj = (payload.pesapal as PaymentsProviderProbe | undefined) || null;
      const webhookObj = (payload.webhookSelfTest as PaymentsWebhookSelfTest | undefined) || null;
      const urlsObj =
        (payload.webhookUrls as { paypack: string; pesapal: string } | undefined) ||
        defaultWebhookUrls;

      const allOk =
        Boolean(envObj?.summary?.ok) &&
        Boolean(fsObj?.ok) &&
        Boolean(paypackObj?.ok ?? true) &&
        Boolean(pesapalObj?.ok ?? true) &&
        Boolean(webhookObj?.ok ?? true);

      let firstError: string | null = null;
      let firstHint: string | null = null;
      let stage: string | null = null;

      if (webhookObj && !webhookObj.ok) {
        stage = "webhook";
        firstError = webhookObj.error || "Webhook HMAC self-test failed";
        firstHint = webhookObj.hint;
      } else if (paypackObj && !paypackObj.ok) {
        stage = paypackObj.stage || "paypack";
        firstError = paypackObj.error || "Paypack authentication failed";
        firstHint = paypackObj.hint;
      } else if (pesapalObj && !pesapalObj.ok) {
        stage = pesapalObj.stage || "pesapal";
        firstError = pesapalObj.error || "Pesapal authentication failed";
        firstHint = pesapalObj.hint;
      } else if (!fsObj.ok) {
        stage = fsObj.stage || "firestore";
        firstError = fsObj.error || "Firestore connectivity check failed";
      } else if (!envObj?.summary?.ok) {
        stage = "config";
        firstError = `${envObj?.summary?.missingRequired ?? 0} missing required variable(s) and ${envObj?.summary?.invalidCount ?? 0} invalid variable(s) on agaseke-payments.`;
      }

      return {
        workerUrl,
        workerReachable: true,
        diagnosticsDeployed: true,
        status: allOk ? "ok" : "degraded",
        httpStatus: res.status,
        stage,
        wafBlocked: false,
        latencyMs,
        error: firstError ? sanitizePaymentsMessage(firstError) : null,
        hint: firstHint ? sanitizePaymentsMessage(firstHint) : null,
        checkedAt,
        webhookUrls: urlsObj,
        environment: envObj,
        firestore: fsObj,
        paypack: paypackObj,
        pesapal: pesapalObj,
        webhookSelfTest: webhookObj,
      };
    }

    if (res.status === 401 || res.status === 403) {
      if (isCloudflareWafBlock(res.status, res.headers, rawText, payload)) {
        return {
          workerUrl,
          workerReachable: false,
          diagnosticsDeployed: false,
          status: "unreachable",
          httpStatus: res.status,
          stage: "waf",
          wafBlocked: true,
          latencyMs,
          error:
            "Blocked by Cloudflare WAF / Bot Fight Mode before reaching agaseke-payments (HTTP 403).",
          hint: "Allow direct browser probe or add a Cloudflare WAF Skip rule for /health and /diagnostics.",
          checkedAt,
          webhookUrls: defaultWebhookUrls,
          environment: null,
          firestore: null,
          paypack: null,
          pesapal: null,
          webhookSelfTest: null,
        };
      }

      return {
        workerUrl,
        workerReachable: true,
        diagnosticsDeployed: false,
        status: "degraded",
        httpStatus: res.status,
        stage: "auth",
        wafBlocked: false,
        latencyMs,
        error: sanitizePaymentsMessage(
          String(
            payload?.error ||
              payload?.reason ||
              `Payments worker rejected diagnostic auth (HTTP ${res.status})`,
          ),
        ),
        hint: "Verify INTERNAL_AUTH_SECRET matches between Next.js and agaseke-payments, and that your profile has isAdmin: true.",
        checkedAt,
        webhookUrls: defaultWebhookUrls,
        environment: null,
        firestore: null,
        paypack: null,
        pesapal: null,
        webhookSelfTest: null,
      };
    }

    if (res.ok || res.status === 404 || res.status === 405) {
      return {
        workerUrl,
        workerReachable: true,
        diagnosticsDeployed: false,
        status: "unverified",
        httpStatus: res.status,
        stage: "deploy",
        wafBlocked: false,
        latencyMs,
        error: res.ok
          ? "Payments worker responded without ?check=payments diagnostics payload."
          : `Payments worker returned HTTP ${res.status} on /health?check=payments.`,
        hint: "Deploy the updated workers/payments worker (wrangler deploy) to enable live Paypack, Pesapal, and webhook diagnostics.",
        checkedAt,
        webhookUrls: defaultWebhookUrls,
        environment: null,
        firestore: null,
        paypack: null,
        pesapal: null,
        webhookSelfTest: null,
      };
    }

    return {
      workerUrl,
      workerReachable: false,
      diagnosticsDeployed: false,
      status: "unreachable",
      httpStatus: res.status,
      stage: "worker",
      wafBlocked: false,
      latencyMs,
      error: sanitizePaymentsMessage(
        String(payload?.error || `Payments worker returned HTTP ${res.status}`),
      ),
      hint: null,
      checkedAt,
      webhookUrls: defaultWebhookUrls,
      environment: null,
      firestore: null,
      paypack: null,
      pesapal: null,
      webhookSelfTest: null,
    };
  } catch (err: unknown) {
    const rawMsg =
      err instanceof Error
        ? err.name === "TimeoutError" || err.name === "AbortError"
          ? `Timed out after ${timeoutMs}ms`
          : err.message
        : "Failed to reach payments worker";
    return {
      workerUrl,
      workerReachable: false,
      diagnosticsDeployed: false,
      status: "unreachable",
      httpStatus: null,
      stage: "network",
      wafBlocked: false,
      latencyMs: Date.now() - startedAt,
      error: sanitizePaymentsMessage(rawMsg),
      hint: `Verify ${workerUrl} is reachable and deployed.`,
      checkedAt,
      webhookUrls: defaultWebhookUrls,
      environment: null,
      firestore: null,
      paypack: null,
      pesapal: null,
      webhookSelfTest: null,
    };
  }
}

export async function runPaymentsWorkerTest(options: {
  txRef?: string;
  workerUrl?: string;
  internalAuthSecret?: string;
  authorizationHeader?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
} = {}): Promise<PaymentsLiveTestResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const workerUrl = (options.workerUrl || getPaymentsWorkerUrl()).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 12000;
  const checkedAt = new Date().toISOString();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (typeof window === "undefined") {
    headers["User-Agent"] = "Agaseke-Admin-Diagnostics/1.0";
  }
  if (options.internalAuthSecret?.trim()) {
    headers["X-Internal-Auth"] = options.internalAuthSecret.trim();
  }
  if (options.authorizationHeader?.trim()) {
    headers.Authorization = options.authorizationHeader.trim();
  }

  try {
    const res = await fetchImpl(`${workerUrl}/api/payments/diagnostics/test`, {
      method: "POST",
      headers,
      cache: "no-store",
      body: JSON.stringify({
        ...(options.txRef?.trim() ? { txRef: options.txRef.trim() } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const rawText = await res.text();
    let payload: Record<string, unknown> | null = null;
    try {
      payload = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      payload = null;
    }

    if (res.ok && payload) {
      return {
        ok: Boolean(payload.ok),
        httpStatus: res.status,
        wafBlocked: false,
        diagnosticsDeployed: true,
        checkedAt: typeof payload.checkedAt === "string" ? payload.checkedAt : checkedAt,
        paypack: (payload.paypack as PaymentsProviderProbe | undefined) ?? null,
        pesapal: (payload.pesapal as PaymentsProviderProbe | undefined) ?? null,
        webhookSelfTest: (payload.webhookSelfTest as PaymentsWebhookSelfTest | undefined) ?? null,
        transaction: (payload.transaction as TransactionTraceResult | undefined) ?? null,
        error: null,
        hint: null,
      };
    }

    if (isCloudflareWafBlock(res.status, res.headers, rawText, payload)) {
      return {
        ok: false,
        httpStatus: res.status,
        wafBlocked: true,
        diagnosticsDeployed: false,
        checkedAt,
        paypack: null,
        pesapal: null,
        webhookSelfTest: null,
        transaction: null,
        error:
          "Blocked by Cloudflare WAF / Bot Fight Mode (HTTP 403) when testing from Next.js server.",
        hint: "Retry directly from your browser session or add a WAF Skip rule for diagnostics.",
      };
    }

    if (res.status === 404 || res.status === 405) {
      return {
        ok: false,
        httpStatus: res.status,
        wafBlocked: false,
        diagnosticsDeployed: false,
        checkedAt,
        paypack: null,
        pesapal: null,
        webhookSelfTest: null,
        transaction: null,
        error: `Payments worker does not expose /api/payments/diagnostics/test yet (HTTP ${res.status}).`,
        hint: "Deploy the updated workers/payments worker (wrangler deploy) to run live provider & webhook self-tests.",
      };
    }

    return {
      ok: false,
      httpStatus: res.status,
      wafBlocked: false,
      diagnosticsDeployed: false,
      checkedAt,
      paypack: null,
      pesapal: null,
      webhookSelfTest: null,
      transaction: null,
      error: sanitizePaymentsMessage(
        String(
          payload?.error ||
            payload?.reason ||
            `Payments worker returned HTTP ${res.status}`,
        ),
      ),
      hint: "Verify INTERNAL_AUTH_SECRET matches between Next.js and agaseke-payments.",
    };
  } catch (err: unknown) {
    const rawMsg =
      err instanceof Error
        ? err.name === "TimeoutError" || err.name === "AbortError"
          ? `Timed out after ${timeoutMs}ms`
          : err.message
        : "Failed to reach payments worker";
    return {
      ok: false,
      httpStatus: null,
      wafBlocked: false,
      diagnosticsDeployed: false,
      checkedAt,
      paypack: null,
      pesapal: null,
      webhookSelfTest: null,
      transaction: null,
      error: sanitizePaymentsMessage(rawMsg),
      hint: `Ensure ${workerUrl} is running and reachable.`,
    };
  }
}
