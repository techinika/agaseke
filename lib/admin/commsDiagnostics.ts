export type CommsConfigStatus = "ok" | "missing" | "invalid" | "defaulted";
export type CommsConfigCategory = "aws" | "sender" | "firebase" | "security" | "bindings" | "app";

export interface CommsConfigCheck {
  key: string;
  label: string;
  category: CommsConfigCategory;
  required: boolean;
  status: CommsConfigStatus;
  summary: string;
}

export interface CommsSesHealth {
  ok: boolean;
  status: "ok" | "warning" | "error";
  stage: string | null;
  region: string;
  fromEmail: string | null;
  httpStatus: number | null;
  awsCode: string | null;
  sendingEnabled: boolean | null;
  productionAccessEnabled: boolean | null;
  enforcementStatus: string | null;
  max24HourSend: number | null;
  sentLast24Hours: number | null;
  maxSendRate: number | null;
  identityDomain: string | null;
  identityVerified: boolean | null;
  identityStatus: string | null;
  latencyMs: number;
  error: string | null;
  hint: string | null;
}

export interface CommsFirestoreHealth {
  ok: boolean;
  latencyMs: number;
  httpStatus: number | null;
  stage?: string;
  error?: string;
}

export interface CommsWorkerProbeResult {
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
  queueBound: boolean | null;
  environment: {
    summary: {
      ok: boolean;
      total: number;
      okCount: number;
      missingRequired: number;
      invalidCount: number;
      warningCount: number;
    };
    checks: CommsConfigCheck[];
  } | null;
  firestore: CommsFirestoreHealth | null;
  ses: CommsSesHealth | null;
}

export interface RecentCommsError {
  id: string;
  source: "sentEmails" | "activityLogs";
  purpose: string;
  recipient: string;
  subject: string;
  error: string;
  createdAt: string | null;
}

export interface CommsDiagnosticsReport {
  checkedAt: string;
  worker: CommsWorkerProbeResult;
  appEnvChecks: CommsConfigCheck[];
  recentErrors: RecentCommsError[];
}

export interface AdminTestEmailResult {
  ok: boolean;
  httpStatus: number | null;
  wafBlocked: boolean;
  messageId: string | null;
  from: string | null;
  to: string;
  region: string | null;
  durationMs: number;
  error: string | null;
  code: string | null;
  stage: string | null;
  sesStatus: number | null;
  awsCode: string | null;
  hint: string | null;
}

export function getCommsWorkerUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = (env.NEXT_PUBLIC_COMMS_WORKER_URL || "").trim() || "https://comms.api.agaseke.me";
  return raw.replace(/\/+$/, "");
}

export function sanitizeCommsMessage(raw: string, maxLen = 280): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
    .replace(/-----BEGIN[^-]+-----[\s\S]*?-----END[^-]+-----/g, "[private-key]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function isCloudflareWafBlock(status: number, headers: Headers | undefined, rawText: string, parsedJson: unknown): boolean {
  if (status !== 403 || parsedJson !== null) return false;
  const cfMitigated = headers?.get?.("cf-mitigated");
  const contentType = (headers?.get?.("content-type") || "").toLowerCase();
  return (
    Boolean(cfMitigated) ||
    contentType.includes("text/html") ||
    /<!doctype html|<html|cloudflare|attention required|just a moment/i.test(rawText) ||
    rawText.trim().length > 0
  );
}

export function getAppCommsEnvChecks(
  env: Record<string, string | undefined> = process.env,
): CommsConfigCheck[] {
  const workerUrl = (env.NEXT_PUBLIC_COMMS_WORKER_URL || "").trim();
  let urlStatus: CommsConfigStatus = "defaulted";
  let urlSummary = "Not set in Next.js env; defaulting to https://comms.api.agaseke.me.";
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
      key: "NEXT_PUBLIC_COMMS_WORKER_URL",
      label: "Next.js Comms Worker URL",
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

export async function probeCommsWorkerDiagnostics(options: {
  workerUrl?: string;
  internalAuthSecret?: string;
  authorizationHeader?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
} = {}): Promise<CommsWorkerProbeResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const workerUrl = (options.workerUrl || getCommsWorkerUrl()).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 9000;
  const checkedAt = new Date().toISOString();
  const startedAt = Date.now();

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
    const res = await fetchImpl(`${workerUrl}/health?check=comms`, {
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

    if (payload && payload.environment && payload.ses && payload.firestore) {
      const envObj = payload.environment as CommsWorkerProbeResult["environment"];
      const sesObj = payload.ses as CommsSesHealth;
      const fsObj = payload.firestore as CommsFirestoreHealth;
      const allOk =
        Boolean(envObj?.summary?.ok) && Boolean(fsObj?.ok) && Boolean(sesObj?.ok);

      let firstError: string | null = null;
      let firstHint: string | null = null;
      let stage: string | null = null;

      if (!sesObj.ok) {
        stage = sesObj.stage || "ses";
        firstError = sesObj.error || "Amazon SES check failed";
        firstHint = sesObj.hint;
      } else if (!fsObj.ok) {
        stage = fsObj.stage || "firestore";
        firstError = fsObj.error || "Firestore connectivity check failed";
      } else if (!envObj?.summary?.ok) {
        stage = "config";
        firstError = `${envObj?.summary?.missingRequired ?? 0} missing required variable(s) and ${envObj?.summary?.invalidCount ?? 0} invalid variable(s) on agaseke-comms.`;
      } else if (sesObj.status === "warning") {
        stage = sesObj.stage || "ses";
        firstHint = sesObj.hint || sesObj.error;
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
        error: firstError ? sanitizeCommsMessage(firstError) : null,
        hint: firstHint ? sanitizeCommsMessage(firstHint) : null,
        checkedAt,
        queueBound: typeof payload.queueBound === "boolean" ? payload.queueBound : null,
        environment: envObj,
        firestore: fsObj,
        ses: sesObj,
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
          error: "Blocked by Cloudflare WAF / Bot Fight Mode before reaching agaseke-comms (HTTP 403).",
          hint: "Allow direct browser probe or add a Cloudflare WAF Skip rule for /health and /diagnostics.",
          checkedAt,
          queueBound: null,
          environment: null,
          firestore: null,
          ses: null,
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
        error: sanitizeCommsMessage(
          String(payload?.error || payload?.reason || `Comms worker rejected diagnostic auth (HTTP ${res.status})`),
        ),
        hint: "Verify INTERNAL_AUTH_SECRET matches between Next.js and agaseke-comms, and that your profile has isAdmin: true.",
        checkedAt,
        queueBound: null,
        environment: null,
        firestore: null,
        ses: null,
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
          ? "Comms worker responded without ?check=comms diagnostics payload."
          : `Comms worker returned HTTP ${res.status} on /health?check=comms.`,
        hint: "Deploy the updated workers/comms worker (wrangler deploy) to enable live SES & env var diagnostics.",
        checkedAt,
        queueBound: null,
        environment: null,
        firestore: null,
        ses: null,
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
      error: sanitizeCommsMessage(
        String(payload?.error || `Comms worker returned HTTP ${res.status}`),
      ),
      hint: null,
      checkedAt,
      queueBound: null,
      environment: null,
      firestore: null,
      ses: null,
    };
  } catch (err: unknown) {
    const rawMsg =
      err instanceof Error
        ? err.name === "TimeoutError" || err.name === "AbortError"
          ? `Timed out after ${timeoutMs}ms`
          : err.message
        : "Failed to reach comms worker";
    return {
      workerUrl,
      workerReachable: false,
      diagnosticsDeployed: false,
      status: "unreachable",
      httpStatus: null,
      stage: "network",
      wafBlocked: false,
      latencyMs: Date.now() - startedAt,
      error: sanitizeCommsMessage(rawMsg),
      hint: `Verify ${workerUrl} is reachable and deployed.`,
      checkedAt,
      queueBound: null,
      environment: null,
      firestore: null,
      ses: null,
    };
  }
}

export async function sendAdminTestEmailToWorker(params: {
  to: string;
  subject?: string;
  message?: string;
  triggeredBy?: string;
  workerUrl?: string;
  internalAuthSecret?: string;
  authorizationHeader?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<AdminTestEmailResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const workerUrl = (params.workerUrl || getCommsWorkerUrl()).replace(/\/+$/, "");
  const timeoutMs = params.timeoutMs ?? 12000;
  const startedAt = Date.now();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (typeof window === "undefined") {
    headers["User-Agent"] = "Agaseke-Admin-Diagnostics/1.0";
  }
  if (params.internalAuthSecret?.trim()) {
    headers["X-Internal-Auth"] = params.internalAuthSecret.trim();
  }
  if (params.authorizationHeader?.trim()) {
    headers.Authorization = params.authorizationHeader.trim();
  }

  try {
    const res = await fetchImpl(workerUrl, {
      method: "POST",
      headers,
      cache: "no-store",
      body: JSON.stringify({
        purpose: "test_email",
        to: params.to,
        data: {
          to: params.to,
          ...(params.subject?.trim() ? { subject: params.subject.trim() } : {}),
          ...(params.message?.trim() ? { message: params.message.trim() } : {}),
          ...(params.triggeredBy?.trim() ? { triggeredBy: params.triggeredBy.trim() } : {}),
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const durationMs = Date.now() - startedAt;
    const rawText = await res.text();
    let payload: Record<string, unknown> | null = null;
    try {
      payload = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      payload = null;
    }

    if (res.ok && payload?.success === true) {
      const delivery = (payload.delivery || {}) as {
        from?: string;
        to?: string[];
        region?: string;
        durationMs?: number;
      };
      return {
        ok: true,
        httpStatus: res.status,
        wafBlocked: false,
        messageId: typeof payload.messageId === "string" ? payload.messageId : null,
        from: typeof delivery.from === "string" ? delivery.from : null,
        to: params.to,
        region: typeof delivery.region === "string" ? delivery.region : null,
        durationMs: typeof delivery.durationMs === "number" ? delivery.durationMs : durationMs,
        error: null,
        code: null,
        stage: null,
        sesStatus: 200,
        awsCode: null,
        hint: null,
      };
    }

    if (isCloudflareWafBlock(res.status, res.headers, rawText, payload)) {
      return {
        ok: false,
        httpStatus: res.status,
        wafBlocked: true,
        messageId: null,
        from: null,
        to: params.to,
        region: null,
        durationMs,
        error: "Blocked by Cloudflare WAF / Bot Fight Mode (HTTP 403) when sending from Next.js server.",
        code: "WafBlocked",
        stage: "waf",
        sesStatus: null,
        awsCode: null,
        hint: "Retry directly from your browser session or bypass WAF Bot Fight Mode for server probes.",
      };
    }

    const rawError =
      (typeof payload?.error === "string" && payload.error) ||
      (typeof payload?.reason === "string" && payload.reason) ||
      `Comms worker returned HTTP ${res.status}`;

    return {
      ok: false,
      httpStatus: res.status,
      wafBlocked: false,
      messageId: null,
      from: null,
      to: params.to,
      region: null,
      durationMs,
      error: sanitizeCommsMessage(rawError),
      code: typeof payload?.code === "string" ? payload.code : null,
      stage: typeof payload?.stage === "string" ? payload.stage : null,
      sesStatus: typeof payload?.sesStatus === "number" ? payload.sesStatus : null,
      awsCode: typeof payload?.awsCode === "string" ? payload.awsCode : null,
      hint: typeof payload?.hint === "string" ? sanitizeCommsMessage(payload.hint) : null,
    };
  } catch (err: unknown) {
    const rawMsg =
      err instanceof Error
        ? err.name === "TimeoutError" || err.name === "AbortError"
          ? `Request timed out after ${timeoutMs}ms`
          : err.message
        : "Failed to reach comms worker";
    return {
      ok: false,
      httpStatus: null,
      wafBlocked: false,
      messageId: null,
      from: null,
      to: params.to,
      region: null,
      durationMs: Date.now() - startedAt,
      error: sanitizeCommsMessage(rawMsg),
      code: "NetworkError",
      stage: "network",
      sesStatus: null,
      awsCode: null,
      hint: `Ensure ${workerUrl} is running and reachable.`,
    };
  }
}
