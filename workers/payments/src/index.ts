import { optionalAuth, requireAuth, unauthorized } from "./auth";
import { corsHeaders } from "./cors";
import { handleHealthRequest } from "./health";
import {
  inspectPaymentsConfig,
  inspectTransactionRef,
  isAdminUser,
  probePaypackAuth,
  probePesapalAuth,
  testPaypackWebhookHmac,
} from "./diagnostics";
import type { Env, InitRequest, PesapalIPNPayload } from "./types";
import { initiateMomoPayment } from "./services/momo";
import { initiateCardPayment } from "./services/card";
import {
  confirmTransactionManually,
  drainDispatchOutbox,
  expireStalePendingTransactions,
  handlePaypackWebhook,
  handlePesapalIPN,
} from "./services/webhooks";
import { PaymentRequestError, resolveRequestedType } from "./services/pricing";
import { WebhookError } from "./services/webhookVerify";
import { getPublicTransactionStatus, getUserTransactions } from "./services/transactions";
import { cancelTransaction, retryTransaction, RetryError } from "./services/retry";
import { logActivity } from "./logger";
import { checkRateLimit } from "./rateLimit";
import { drainPending, flushPending } from "./audit";
import { refreshFxRates } from "./services/fxRates";
import { getAvailableMethods } from "./money/rails";
import { createCheckoutQuote } from "./services/quotes";
import { createPaymentRepository } from "./services/repository";
import { isCurrencyCode } from "./money/registry.generated";
import type { ExecutionContext } from "@cloudflare/workers-types";

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.byteLength !== bBytes.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.byteLength; i += 1) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

async function requireInternalOrAdmin(
  request: Request,
  env: Env,
  origin: string | null,
): Promise<{ uid: string; email: string | null; viaInternal: boolean } | Response> {
  const internal = request.headers.get("X-Internal-Auth");
  if (
    internal &&
    env.INTERNAL_AUTH_SECRET &&
    timingSafeEqual(internal, env.INTERNAL_AUTH_SECRET)
  ) {
    return { uid: "internal-admin", email: null, viaInternal: true };
  }

  const auth = await requireAuth(request, env.FIREBASE_API_KEY, env.FIREBASE_PROJECT_ID);
  if (auth instanceof Response) return auth;
  const admin = await isAdminUser(auth.uid, env);
  if (!admin) {
    return json({ error: "Insufficient permissions" }, 403, origin);
  }
  return { uid: auth.uid, email: auth.email, viaInternal: false };
}

function json(data: unknown, status = 200, origin?: string | null): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...corsHeaders(origin || null) },
  });
}

async function parseJsonBody<T>(request: Request): Promise<T> {
  try {
    const parsed = (await request.json()) as T;
    if (!parsed || typeof parsed !== "object") {
      throw new PaymentRequestError("INVALID_BODY", "Request body must be a JSON object");
    }
    return parsed;
  } catch (err) {
    if (err instanceof PaymentRequestError) throw err;
    throw new PaymentRequestError("INVALID_JSON", "Invalid JSON request body");
  }
}

function getClientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
}

function isRateLimited(
  request: Request,
  maxRequests = 30,
  windowMs = 60000,
  identity?: string,
): Response | null {
  const origin = request.headers.get("origin");
  const key = identity || getClientIp(request);
  const path = new URL(request.url).pathname;
  const result = checkRateLimit(`${key}:${path}`, maxRequests, windowMs);
  if (!result.allowed) {
    return new Response(JSON.stringify({ error: "Too many requests" }), {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": String(Math.ceil((result.resetAt - Date.now()) / 1000)),
        ...corsHeaders(origin),
      },
    });
  }
  return null;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const origin = request.headers.get("origin");
      const url = new URL(request.url);
      const path = url.pathname;

      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders(origin) });
      }

      try {
        if ((path === "/health" || path === "/diagnostics") && request.method === "GET") {
          return handleHealthRequest(request, env, "agaseke-payments");
        }

        if (path === "/api/payments/methods" && request.method === "GET") {
          const currency = (url.searchParams.get("currency") || "").toUpperCase();
          const country = url.searchParams.get("country") || undefined;
          if (!isCurrencyCode(currency)) {
            return json(
              { error: "A registered currency is required", methods: [] },
              400,
              origin,
            );
          }
          const methods = getAvailableMethods(currency, country);
          return json(
            {
              currency,
              country: country || null,
              supported: methods.length > 0,
              methods,
            },
            200,
            origin,
          );
        }

        if (
          path === "/api/payments/webhooks/paypack" &&
          (request.method === "HEAD" || request.method === "GET")
        ) {
          return new Response(
            request.method === "HEAD"
              ? null
              : JSON.stringify({ ok: true, service: "agaseke-payments", endpoint: "paypack-webhook" }),
            {
              status: 200,
              headers: { "content-type": "application/json", ...corsHeaders(origin) },
            },
          );
        }

        if (path === "/api/payments/webhooks/paypack" && request.method === "POST") {
          const limited = isRateLimited(request, 20, 60000);
          if (limited) return limited;
          console.log("[paypack-webhook] received", {
            method: request.method,
            path,
            signaturePresent: Boolean(request.headers.get("x-paypack-signature")),
          });
          const body = await request.text();
          const signature = request.headers.get("x-paypack-signature");
          const result = await handlePaypackWebhook(env, body, signature);
          console.log("[paypack-webhook] completed", result);
          return json(result, 200, origin);
        }

        if (path === "/api/payments/webhooks/pesapal" && request.method === "HEAD") {
          return new Response(null, { status: 200, headers: corsHeaders(origin) });
        }

        if (path === "/api/payments/webhooks/pesapal" && request.method === "GET") {
          const getParam = (...keys: string[]): string => {
            for (const key of keys) {
              const v = url.searchParams.get(key);
              if (v && v.trim()) return v.trim();
            }
            for (const [k, v] of url.searchParams.entries()) {
              if (keys.some((target) => target.toLowerCase() === k.toLowerCase()) && v.trim()) {
                return v.trim();
              }
            }
            return "";
          };
          const orderTrackingId = getParam("OrderTrackingId", "orderTrackingId", "order_tracking_id");
          const orderMerchantReference = getParam(
            "OrderMerchantReference",
            "orderMerchantReference",
            "order_merchant_reference",
          );
          const orderNotificationType = getParam(
            "OrderNotificationType",
            "orderNotificationType",
            "order_notification_type",
          );
          if (!orderTrackingId && !orderMerchantReference && !orderNotificationType) {
            return json({ ok: true, service: "agaseke-payments", endpoint: "pesapal-ipn" }, 200, origin);
          }
          const limited = isRateLimited(request, 20, 60000);
          if (limited) return limited;
          console.log("[pesapal-ipn] received", {
            method: request.method,
            path,
            orderNotificationType,
            trackingIdPresent: Boolean(orderTrackingId),
            merchantRefPresent: Boolean(orderMerchantReference),
          });
          const result = await handlePesapalIPN(env, {
            OrderTrackingId: orderTrackingId,
            OrderMerchantReference: orderMerchantReference,
            OrderNotificationType: orderNotificationType,
          });
          console.log("[pesapal-ipn] completed", result);
          return json(result, 200, origin);
        }

        if (path === "/api/payments/webhooks/pesapal" && request.method === "POST") {
          const limited = isRateLimited(request, 20, 60000);
          if (limited) return limited;

          const getQueryParam = (...keys: string[]): string => {
            for (const [k, v] of url.searchParams.entries()) {
              if (keys.some((target) => target.toLowerCase() === k.toLowerCase()) && v.trim()) {
                return v.trim();
              }
            }
            return "";
          };

          const rawBody = await request.text();
          let parsed: Record<string, unknown> = {};
          if (rawBody.trim()) {
            try {
              const candidate = JSON.parse(rawBody) as unknown;
              if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
                throw new WebhookError("INVALID_PAYLOAD", "Invalid Pesapal webhook payload", 400);
              }
              parsed = candidate as Record<string, unknown>;
            } catch (parseErr) {
              if (parseErr instanceof WebhookError) throw parseErr;
              const qsTracking = getQueryParam("OrderTrackingId", "orderTrackingId", "order_tracking_id");
              const qsRef = getQueryParam(
                "OrderMerchantReference",
                "orderMerchantReference",
                "order_merchant_reference",
              );
              if (!qsTracking && !qsRef) {
                throw new WebhookError("INVALID_PAYLOAD", "Invalid Pesapal webhook JSON", 400);
              }
            }
          }

          const pickField = (keys: string[]): string => {
            for (const key of keys) {
              const val = parsed[key];
              if (typeof val === "string" && val.trim()) return val.trim();
            }
            return getQueryParam(...keys);
          };

          const normalizedPayload: PesapalIPNPayload = {
            OrderTrackingId: pickField(["OrderTrackingId", "orderTrackingId", "order_tracking_id"]),
            OrderMerchantReference: pickField([
              "OrderMerchantReference",
              "orderMerchantReference",
              "order_merchant_reference",
            ]),
            OrderNotificationType: pickField([
              "OrderNotificationType",
              "orderNotificationType",
              "order_notification_type",
            ]),
          };

          console.log("[pesapal-ipn] received", {
            method: request.method,
            path,
            orderNotificationType: normalizedPayload.OrderNotificationType,
            trackingIdPresent: Boolean(normalizedPayload.OrderTrackingId),
            merchantRefPresent: Boolean(normalizedPayload.OrderMerchantReference),
          });
          const result = await handlePesapalIPN(env, normalizedPayload);
          console.log("[pesapal-ipn] completed", result);
          return json(result, 200, origin);
        }

        if (path === "/api/payments/transactions" && request.method === "GET") {
          const auth = await requireAuth(request, env.FIREBASE_API_KEY, env.FIREBASE_PROJECT_ID);
          if (auth instanceof Response) return auth;
          const limited = isRateLimited(
            request,
            30,
            60000,
            `${auth.uid}:${getClientIp(request)}`,
          );
          if (limited) return limited;
          const limit = Number(url.searchParams.get("limit")) || 20;
          const offset = Number(url.searchParams.get("offset")) || 0;
          const result = await getUserTransactions(env, auth.uid, limit, offset);
          return json(result, 200, origin);
        }

        if (path === "/api/payments/transactions/status" && request.method === "GET") {
          const limited = isRateLimited(
            request,
            60,
            60000,
            `status:${getClientIp(request)}`,
          );
          if (limited) return limited;
          const ref = (url.searchParams.get("ref") || "").trim();
          if (!/^[A-Za-z0-9._:-]{8,128}$/.test(ref)) {
            return json({ error: "Valid transaction reference is required" }, 400, origin);
          }
          const result = await getPublicTransactionStatus(env, ref);
          if (!result) {
            return json({ error: "Transaction not found" }, 404, origin);
          }
          return json(result, 200, origin);
        }

        if (request.method !== "POST") {
          return json({ error: "Method not allowed" }, 405, origin);
        }

        if (path === "/api/payments/diagnostics/test") {
          const adminAuth = await requireInternalOrAdmin(request, env, origin);
          if (adminAuth instanceof Response) return adminAuth;
          const body = (await request.json().catch(() => ({}))) as { txRef?: string };
          const txRef = typeof body?.txRef === "string" ? body.txRef.trim() : "";

          const environment = inspectPaymentsConfig(env);
          const [paypackWithToken, pesapal, webhookSelfTest] = await Promise.all([
            probePaypackAuth(env, Boolean(txRef)),
            probePesapalAuth(env),
            testPaypackWebhookHmac(env),
          ]);
          const paypackToken = paypackWithToken.token ?? null;
          const { token: _discardedToken, ...paypack } = paypackWithToken;
          void _discardedToken;

          const transaction = txRef
            ? await inspectTransactionRef(env, txRef, paypackToken)
            : null;

          const ok =
            environment.summary.ok &&
            paypack.ok &&
            pesapal.ok &&
            webhookSelfTest.ok;

          return json(
            {
              ok,
              checkedAt: new Date().toISOString(),
              environment,
              paypack,
              pesapal,
              webhookSelfTest,
              transaction,
            },
            200,
            origin,
          );
        }

        if (path === "/api/payments/admin/confirm") {
          const adminAuth = await requireInternalOrAdmin(request, env, origin);
          if (adminAuth instanceof Response) return adminAuth;
          const body = await parseJsonBody<{
            ref?: string;
            docId?: string;
            note?: string;
            adminUid?: string;
            adminEmail?: string;
          }>(request);
          const resolvedAdminUid =
            adminAuth.viaInternal && typeof body.adminUid === "string" && body.adminUid.trim()
              ? body.adminUid.trim()
              : adminAuth.uid;
          const resolvedAdminEmail =
            adminAuth.viaInternal && typeof body.adminEmail === "string" && body.adminEmail.trim()
              ? body.adminEmail.trim()
              : adminAuth.email;

          const result = await confirmTransactionManually(env, {
            ref: body.ref,
            docId: body.docId,
            adminUid: resolvedAdminUid,
            adminEmail: resolvedAdminEmail,
            note: typeof body.note === "string" ? body.note.trim() : undefined,
          });
          return json(result, 200, origin);
        }

        if (path === "/api/payments/momo/initiate") {
          const maybeAuth = await optionalAuth(
            request,
            env.FIREBASE_API_KEY,
            env.FIREBASE_PROJECT_ID,
          );
          if (maybeAuth instanceof Response) return maybeAuth;
          const body = await parseJsonBody<InitRequest>(request);
          const requestedType = resolveRequestedType(
            body as unknown as Record<string, unknown>,
          );
          if (!maybeAuth && requestedType !== "support" && requestedType !== "gift") {
            return unauthorized(origin, "Authentication required for this payment type");
          }
          const callerUid = maybeAuth ? maybeAuth.uid : "anonymous";
          const rateIdentity = maybeAuth
            ? `${maybeAuth.uid}:${getClientIp(request)}`
            : `anon:${getClientIp(request)}`;
          const limited = isRateLimited(request, 10, 60000, rateIdentity);
          if (limited) return limited;
          const result = await initiateMomoPayment(
            env,
            body,
            callerUid,
            request.headers.get("idempotency-key") ?? undefined,
            { userEmail: maybeAuth?.email ?? null },
          );
          return json(result, 200, origin);
        }

        if (path === "/api/payments/card/initiate") {
          const maybeAuth = await optionalAuth(
            request,
            env.FIREBASE_API_KEY,
            env.FIREBASE_PROJECT_ID,
          );
          if (maybeAuth instanceof Response) return maybeAuth;
          const body = await parseJsonBody<InitRequest>(request);
          const requestedType = resolveRequestedType(
            body as unknown as Record<string, unknown>,
          );
          if (!maybeAuth && requestedType !== "support" && requestedType !== "gift") {
            return unauthorized(origin, "Authentication required for this payment type");
          }
          const callerUid = maybeAuth ? maybeAuth.uid : "anonymous";
          const rateIdentity = maybeAuth
            ? `${maybeAuth.uid}:${getClientIp(request)}`
            : `anon:${getClientIp(request)}`;
          const limited = isRateLimited(request, 10, 60000, rateIdentity);
          if (limited) return limited;
          const result = await initiateCardPayment(
            env,
            body,
            callerUid,
            request.headers.get("idempotency-key") ?? undefined,
            { requestOrigin: origin, userEmail: maybeAuth?.email ?? null },
          );
          return json(result, 200, origin);
        }

        if (path === "/api/payments/transactions/cancel") {
          const maybeAuth = await optionalAuth(
            request,
            env.FIREBASE_API_KEY,
            env.FIREBASE_PROJECT_ID,
          );
          if (maybeAuth instanceof Response) return maybeAuth;
          const body = await parseJsonBody<{ ref?: string; guestToken?: string }>(request);
          const guestToken =
            typeof body.guestToken === "string" ? body.guestToken.trim() : "";
          if (!maybeAuth && !guestToken) {
            return unauthorized(origin, "Authentication required");
          }
          const rateIdentity = maybeAuth
            ? `${maybeAuth.uid}:${getClientIp(request)}`
            : `anon:${getClientIp(request)}`;
          const limited = isRateLimited(request, 20, 60000, rateIdentity);
          if (limited) return limited;
          try {
            const result = await cancelTransaction(
              env,
              maybeAuth?.uid || "anonymous",
              body.ref || "",
              maybeAuth?.email ?? null,
              guestToken,
            );
            return json(result, 200, origin);
          } catch (err) {
            if (err instanceof RetryError) {
              return json({ error: err.message }, err.statusCode, origin);
            }
            throw err;
          }
        }

        const auth = await requireAuth(request, env.FIREBASE_API_KEY, env.FIREBASE_PROJECT_ID);
        if (auth instanceof Response) return auth;

        if (path === "/api/payments/quote" && request.method === "POST") {
          const limited = isRateLimited(
            request,
            20,
            60000,
            `${auth.uid}:${getClientIp(request)}`,
          );
          if (limited) return limited;
          const body = await parseJsonBody<InitRequest>(request);
          const result = await createCheckoutQuote(
            env,
            body,
            auth.uid,
            createPaymentRepository(env),
          );
          const quote = result.quote;
          return json(
            {
              quoteId: quote?.id ?? null,
              type: result.native.type,
              sourceCurrency: result.native.currency,
              sourceAmount: result.sourceAmount,
              chargeCurrency: quote?.toCurrency ?? result.native.currency,
              chargeAmount: result.targetAmount ?? result.sourceAmount,
              rate: quote?.rate ?? 1,
              spreadBps: quote?.spreadBps ?? 0,
              rateSource: quote?.rateSource ?? null,
              rateTimestamp: quote?.rateTimestamp ?? null,
              expiresAt: quote?.expiresAt ?? null,
            },
            200,
            origin,
          );
        }

        if (path === "/api/payments/transactions/retry") {
          const limited = isRateLimited(
            request,
            10,
            60000,
            `${auth.uid}:${getClientIp(request)}`,
          );
          if (limited) return limited;
          const body = await parseJsonBody<{ ref?: string; phone?: string }>(request);
          try {
            const result = await retryTransaction(env, auth.uid, body.ref || "", {
              phone: body.phone,
              requestOrigin: origin,
              userEmail: auth.email,
            });
            return json(result, 200, origin);
          } catch (err) {
            if (err instanceof RetryError) {
              return json({ error: err.message }, err.statusCode, origin);
            }
            throw err;
          }
        }

        if (path === "/api/payments/transactions/resume") {
          const limited = isRateLimited(
            request,
            10,
            60000,
            `${auth.uid}:${getClientIp(request)}`,
          );
          if (limited) return limited;
          const body = await parseJsonBody<{ ref?: string; phone?: string }>(request);
          try {
            const result = await retryTransaction(env, auth.uid, body.ref || "", {
              allowPending: true,
              phone: body.phone,
              requestOrigin: origin,
              userEmail: auth.email,
            });
            return json(result, 200, origin);
          } catch (err) {
            if (err instanceof RetryError) {
              return json({ error: err.message }, err.statusCode, origin);
            }
            throw err;
          }
        }

        return json({ error: "Not found" }, 404, origin);
      } catch (err: unknown) {
        if (err instanceof PaymentRequestError) {
          return json({ error: err.message, code: err.code }, err.statusCode, origin);
        }
        if (err instanceof WebhookError) {
          console.error("[payments] webhook error", {
            method: request.method,
            path: url.pathname,
            code: err.code,
            statusCode: err.statusCode,
            message: err.message,
          });
          return json({ error: err.message, code: err.code }, err.statusCode, origin);
        }
        const message = err instanceof Error ? err.message : "Internal error";
        console.error("[payments] request failed", {
          method: request.method,
          path: url.pathname,
          error: message,
          stack: err instanceof Error ? err.stack : String(err),
        });
        await logActivity(env, "error", "payment", `Payments error: ${message}`, {
          path: url.pathname,
          method: request.method,
          error: err instanceof Error ? err.message : String(err),
        }).catch((logErr) => { console.error("Failed to log activity", logErr); });
        return json({ error: "Internal server error" }, 500, origin);
      }
    } finally {
      drainPending(ctx);
    }
  },

  // Retries domain callbacks that failed after a verified payment success
  // (AGA-PAY-004). Records are written atomically with the credit marker.
  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    try {
      const summary = await drainDispatchOutbox(env);
      console.log("[dispatch-outbox] drained", summary);
      if (summary.failed > 0 || summary.dead > 0) {
        await logActivity(
          env,
          "error",
          "payment",
          "Dispatch outbox has failed deliveries",
          summary,
        ).catch(() => {});
      }
    } catch (err) {
      console.error("[dispatch-outbox] drain failed", err);
    }

    try {
      const stale = await expireStalePendingTransactions(env);
      if (stale.stalled > 0) {
        console.log("[stale-tx] expired", stale);
      }
    } catch (err) {
      console.error("[stale-tx] sweep failed", err);
    }

    try {
      const fx = await refreshFxRates(env, { fetchImpl: fetch });
      console.log("[fx-rates] refresh", {
        skipped: fx.skipped,
        reason: fx.reason,
        fetchedAt: fx.snapshot?.fetchedAt,
        source: fx.snapshot?.source,
      });
    } catch (err) {
      console.error("[fx-rates] refresh failed", err);
      await logActivity(env, "error", "payment", "FX rate refresh failed", {
        error: err instanceof Error ? err.message : String(err),
      }).catch(() => {});
    } finally {
      ctx.waitUntil(flushPending());
    }
  },
};