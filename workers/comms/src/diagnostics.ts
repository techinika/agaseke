import type { Env } from "./types";
import { SesError } from "./ses";

export type ConfigCheckStatus = "ok" | "missing" | "invalid" | "defaulted";
export type ConfigCategory = "aws" | "sender" | "firebase" | "security" | "bindings";

export interface CommsConfigCheck {
  key: string;
  label: string;
  category: ConfigCategory;
  required: boolean;
  status: ConfigCheckStatus;
  summary: string;
}

export interface CommsConfigReport {
  summary: {
    ok: boolean;
    total: number;
    okCount: number;
    missingRequired: number;
    invalidCount: number;
    warningCount: number;
  };
  checks: CommsConfigCheck[];
}

export interface ClassifiedCommsError {
  httpStatus: number;
  error: string;
  code: string;
  stage: "validation" | "config" | "auth" | "ses" | "firestore" | "network" | "internal";
  sesStatus: number | null;
  awsCode: string | null;
  hint: string | null;
}

export function sanitizeDiagnosticText(raw: string, maxLen = 300): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
    .replace(/AWS4-HMAC-SHA256[^\r\n]*/gi, "AWS4-HMAC-SHA256 [redacted]")
    .replace(/-----BEGIN[^-]+-----[\s\S]*?-----END[^-]+-----/g, "[private-key]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function isValidEmailAddress(val: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
}

function isValidHttpUrl(val: string): boolean {
  try {
    const u = new URL(val);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function inspectCommsConfig(env: Partial<Env>): CommsConfigReport {
  const checks: CommsConfigCheck[] = [];

  const awsKeyId = (env.AWS_ACCESS_KEY_ID || "").trim();
  checks.push({
    key: "AWS_ACCESS_KEY_ID",
    label: "AWS Access Key ID",
    category: "aws",
    required: true,
    status: !awsKeyId ? "missing" : awsKeyId.length < 16 ? "invalid" : "ok",
    summary: !awsKeyId
      ? "Missing required secret — SES cannot authenticate."
      : awsKeyId.length < 16
        ? "Format looks invalid (expected IAM access key length >= 16)."
        : "Configured (secret redacted).",
  });

  const awsSecret = (env.AWS_SECRET_ACCESS_KEY || "").trim();
  checks.push({
    key: "AWS_SECRET_ACCESS_KEY",
    label: "AWS Secret Access Key",
    category: "aws",
    required: true,
    status: !awsSecret ? "missing" : awsSecret.length < 20 ? "invalid" : "ok",
    summary: !awsSecret
      ? "Missing required secret — SigV4 signing unavailable."
      : awsSecret.length < 20
        ? "Format looks too short for an AWS secret key."
        : "Configured (secret redacted).",
  });

  const awsRegion = (env.AWS_REGION || "").trim();
  const effectiveRegion = awsRegion || "eu-north-1";
  checks.push({
    key: "AWS_REGION",
    label: "AWS SES Region",
    category: "aws",
    required: false,
    status: !awsRegion
      ? "defaulted"
      : /^[a-z]{2}-[a-z-]+-\d+$/.test(awsRegion)
        ? "ok"
        : "invalid",
    summary: !awsRegion
      ? `Not explicitly set; defaulting to ${effectiveRegion}.`
      : /^[a-z]{2}-[a-z-]+-\d+$/.test(awsRegion)
        ? `Configured: ${awsRegion}`
        : `Invalid region format "${awsRegion}" (expected format like eu-north-1).`,
  });

  const fromEmail = (env.FROM_EMAIL || "").trim();
  let fromEmailStatus: ConfigCheckStatus = "ok";
  let fromEmailSummary = `Configured: ${fromEmail}`;
  if (!fromEmail) {
    fromEmailStatus = "missing";
    fromEmailSummary = "Missing required sender address (e.g. no-reply@mail.agaseke.me).";
  } else if (!isValidEmailAddress(fromEmail)) {
    fromEmailStatus = "invalid";
    fromEmailSummary = `Invalid sender email format "${fromEmail}".`;
  } else if (fromEmail.toLowerCase().includes("comms.agaseke.me")) {
    fromEmailStatus = "invalid";
    fromEmailSummary = `Legacy domain detected (${fromEmail}) — update to mail.agaseke.me.`;
  }
  checks.push({
    key: "FROM_EMAIL",
    label: "Default Sender Email",
    category: "sender",
    required: true,
    status: fromEmailStatus,
    summary: fromEmailSummary,
  });

  const fromName = (env.FROM_NAME || "").trim();
  checks.push({
    key: "FROM_NAME",
    label: "Default Sender Name",
    category: "sender",
    required: false,
    status: fromName ? "ok" : "defaulted",
    summary: fromName ? `Configured: ${fromName}` : 'Not set; defaulting to "Agaseke".',
  });

  const appUrl = (env.APP_URL || "").trim();
  checks.push({
    key: "APP_URL",
    label: "App Base URL",
    category: "sender",
    required: false,
    status: !appUrl ? "defaulted" : isValidHttpUrl(appUrl) ? "ok" : "invalid",
    summary: !appUrl
      ? "Not set; defaulting to https://agaseke.me."
      : isValidHttpUrl(appUrl)
        ? `Configured: ${appUrl}`
        : `Invalid URL "${appUrl}".`,
  });

  const assetsUrl = (env.ASSETS_URL || "").trim();
  checks.push({
    key: "ASSETS_URL",
    label: "Assets Base URL",
    category: "sender",
    required: false,
    status: !assetsUrl ? "defaulted" : isValidHttpUrl(assetsUrl) ? "ok" : "invalid",
    summary: !assetsUrl
      ? `Not set; defaulting to ${appUrl || "https://agaseke.me"}.`
      : isValidHttpUrl(assetsUrl)
        ? `Configured: ${assetsUrl}`
        : `Invalid URL "${assetsUrl}".`,
  });

  const adminEmail = (env.ADMIN_EMAIL || "").trim();
  checks.push({
    key: "ADMIN_EMAIL",
    label: "Admin Alert Email",
    category: "sender",
    required: false,
    status: !adminEmail
      ? "defaulted"
      : isValidEmailAddress(adminEmail)
        ? "ok"
        : "invalid",
    summary: !adminEmail
      ? "Not set; defaulting to agasekeforcreators@gmail.com."
      : isValidEmailAddress(adminEmail)
        ? `Configured: ${adminEmail}`
        : `Invalid ADMIN_EMAIL "${adminEmail}".`,
  });

  const fbProjectId = (env.FIREBASE_PROJECT_ID || "").trim();
  checks.push({
    key: "FIREBASE_PROJECT_ID",
    label: "Firebase Project ID",
    category: "firebase",
    required: true,
    status: fbProjectId ? "ok" : "missing",
    summary: fbProjectId ? `Configured: ${fbProjectId}` : "Missing required FIREBASE_PROJECT_ID.",
  });

  const fbApiKey = (env.FIREBASE_API_KEY || "").trim();
  checks.push({
    key: "FIREBASE_API_KEY",
    label: "Firebase Web API Key",
    category: "firebase",
    required: true,
    status: !fbApiKey ? "missing" : fbApiKey.length < 20 ? "invalid" : "ok",
    summary: !fbApiKey
      ? "Missing FIREBASE_API_KEY (needed for REST auth verification fallback)."
      : fbApiKey.length < 20
        ? "Format looks too short for a Firebase API key."
        : "Configured (secret redacted).",
  });

  const fbClientEmail = (env.FIREBASE_CLIENT_EMAIL || "").trim();
  checks.push({
    key: "FIREBASE_CLIENT_EMAIL",
    label: "Firebase Service Account Email",
    category: "firebase",
    required: true,
    status: !fbClientEmail
      ? "missing"
      : isValidEmailAddress(fbClientEmail)
        ? "ok"
        : "invalid",
    summary: !fbClientEmail
      ? "Missing FIREBASE_CLIENT_EMAIL for Firestore OAuth signing."
      : isValidEmailAddress(fbClientEmail)
        ? "Configured (service account email redacted)."
        : "Invalid email format in FIREBASE_CLIENT_EMAIL.",
  });

  const fbPrivateKeyRaw = (env.FIREBASE_PRIVATE_KEY || "").trim();
  const normalizedPem = fbPrivateKeyRaw.replace(/\\n/g, "\n");
  const hasPemShape =
    normalizedPem.includes("PRIVATE KEY") || /^[A-Za-z0-9+/=\s]{200,}$/.test(normalizedPem);
  checks.push({
    key: "FIREBASE_PRIVATE_KEY",
    label: "Firebase Private Key",
    category: "firebase",
    required: true,
    status: !fbPrivateKeyRaw ? "missing" : hasPemShape ? "ok" : "invalid",
    summary: !fbPrivateKeyRaw
      ? "Missing FIREBASE_PRIVATE_KEY — cannot access Firestore."
      : hasPemShape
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
      ? "Missing INTERNAL_AUTH_SECRET — server-to-worker & other workers cannot authenticate."
      : internalSecret.length < 12
        ? "Secret is shorter than 12 characters."
        : "Configured (secret redacted).",
  });

  const webhookSecret = (env.COMMS_WEBHOOK_SECRET || "").trim();
  checks.push({
    key: "COMMS_WEBHOOK_SECRET",
    label: "SES/SNS Webhook Secret",
    category: "security",
    required: false,
    status: webhookSecret ? "ok" : "defaulted",
    summary: webhookSecret
      ? "Configured (secret redacted)."
      : "Not set; /webhook relies exclusively on AWS SNS signature verification.",
  });

  const queueBound = Boolean(
    env.AGASEKE_EMAIL_QUEUE && typeof env.AGASEKE_EMAIL_QUEUE.send === "function",
  );
  checks.push({
    key: "AGASEKE_EMAIL_QUEUE",
    label: "Email Queue Binding",
    category: "bindings",
    required: false,
    status: queueBound ? "ok" : "missing",
    summary: queueBound
      ? "Bound (agaseke-email-queue active for bulk jobs)."
      : "Not bound — bulk purposes (broadcast, content_new, message_digest) send inline instead of queuing.",
  });

  const missingRequired = checks.filter((c) => c.required && c.status === "missing").length;
  const invalidCount = checks.filter((c) => c.status === "invalid").length;
  const warningCount = checks.filter((c) => c.status === "defaulted" || (!c.required && c.status === "missing")).length;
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

export function classifyCommsError(err: unknown): ClassifiedCommsError {
  if (err instanceof SesError) {
    const httpStatus =
      err.stage === "config"
        ? 500
        : err.stage === "auth"
          ? 502
          : err.httpStatus >= 400 && err.httpStatus < 500
            ? 502
            : 503;

    return {
      httpStatus,
      error: sanitizeDiagnosticText(err.message),
      code: err.awsCode,
      stage: err.stage,
      sesStatus: err.httpStatus,
      awsCode: err.awsCode,
      hint: err.hint,
    };
  }

  const rawMessage = err instanceof Error ? err.message : String(err || "Unknown error");
  const message = sanitizeDiagnosticText(rawMessage);
  const lower = message.toLowerCase();

  if (lower.includes("unknown purpose")) {
    return {
      httpStatus: 400,
      error: message,
      code: "UnknownPurpose",
      stage: "validation",
      sesStatus: null,
      awsCode: null,
      hint: "Verify the email purpose matches one registered on agaseke-comms.",
    };
  }

  if (
    lower.includes("no recipients resolved") ||
    lower.includes("invalid test recipient email") ||
    lower.includes("missing required fields")
  ) {
    return {
      httpStatus: 400,
      error: message,
      code: "InvalidRecipients",
      stage: "validation",
      sesStatus: null,
      awsCode: null,
      hint: "Check that a valid recipient email address is supplied or exists on the target profile.",
    };
  }

  if (lower.includes("aws ses credentials are not configured") || lower.includes("from_email")) {
    return {
      httpStatus: 500,
      error: message,
      code: "MissingEmailConfig",
      stage: "config",
      sesStatus: null,
      awsCode: null,
      hint: "Configure AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and FROM_EMAIL on agaseke-comms.",
    };
  }

  if (lower.includes("firestore") || lower.includes("oauth") || lower.includes("pkcs8")) {
    return {
      httpStatus: 503,
      error: message,
      code: "FirestoreError",
      stage: "firestore",
      sesStatus: null,
      awsCode: null,
      hint: "Check FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY on agaseke-comms.",
    };
  }

  if (lower.includes("ses error")) {
    const statusMatch = message.match(/SES error \((\d+)\)/i);
    const sesStatus = statusMatch ? Number(statusMatch[1]) : null;
    return {
      httpStatus: 502,
      error: message,
      code: "SesError",
      stage: "ses",
      sesStatus,
      awsCode: null,
      hint: "Review Amazon SES response and verify keys, region (eu-north-1), and verified identities.",
    };
  }

  return {
    httpStatus: 500,
    error: message || "Internal comms worker failure",
    code: "InternalError",
    stage: "internal",
    sesStatus: null,
    awsCode: null,
    hint: null,
  };
}
