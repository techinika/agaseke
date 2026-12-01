import { requireAuth } from "./auth";
import { corsHeaders } from "./cors";
import { handleHealthRequest } from "./health";
import { encrypt, decrypt, isEncrypted } from "./encryption";
import { logError } from "./logger";
import { firestoreGetDoc, firestorePost } from "./firestore";
import { checkRateLimit } from "./rateLimit";
import { drainPending, flushPending } from "./audit";
import type { Env, QueueJob } from "./types";
import type { MessageBatch, ExecutionContext } from "@cloudflare/workers-types";

function json(data: unknown, status = 200, origin?: string | null): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      ...corsHeaders(origin || null),
    },
  });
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
  origin?: string | null,
): Response | null {
  const ip = getClientIp(request);
  const path = new URL(request.url).pathname;
  const result = checkRateLimit(`${ip}:${path}`, maxRequests, windowMs);
  if (!result.allowed) {
    return new Response(JSON.stringify({ error: "Too many requests" }), {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": String(Math.ceil((result.resetAt - Date.now()) / 1000)),
        ...corsHeaders(origin || null),
      },
    });
  }
  return null;
}

function isInternalAuth(request: Request, secret: string): boolean {
  const internal = request.headers.get("X-Internal-Auth");
  if (!internal || !secret) return false;
  const enc = new TextEncoder();
  const a = enc.encode(internal);
  const b = enc.encode(secret);
  const len = Math.max(a.byteLength, b.byteLength);
  let diff = a.byteLength ^ b.byteLength;
  for (let i = 0; i < len; i++) {
    const ba = i < a.byteLength ? a[i] : 0;
    const bb = i < b.byteLength ? b[i] : 0;
    diff |= ba ^ bb;
  }
  return diff === 0;
}

const VALID_LOG_LEVELS = new Set(["info", "warn", "warning", "error", "success"]);

function sanitizeNotificationLink(rawLink: unknown): string | undefined {
  if (typeof rawLink !== "string") return undefined;
  const trimmed = rawLink.trim();
  if (!trimmed) return undefined;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || /[\u0000-\u001F\u007F\\]/.test(trimmed)) {
    return undefined;
  }
  return trimmed.slice(0, 300);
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
        if (path === "/health" && request.method === "GET") {
          return handleHealthRequest(request, env, "agaseke-general");
        }

        if (path === "/api/general/encrypt" && request.method === "POST") {
          const limited = isRateLimited(request, 30, 60000, origin);
          if (limited) return limited;

          if (!isInternalAuth(request, env.INTERNAL_AUTH_SECRET)) {
            const auth = await requireAuth(request, env.FIREBASE_API_KEY, env.FIREBASE_PROJECT_ID);
            if (auth instanceof Response) return auth;
          }

          const { text } = (await request.json()) as { text: string };
          if (!text || typeof text !== "string") {
            return json({ error: "Text is required" }, 400, origin);
          }

          const encrypted = await encrypt(text, env.ENCRYPTION_KEY);
          return json({ encrypted }, 200, origin);
        }

        if (path === "/api/general/decrypt" && request.method === "POST") {
          const limited = isRateLimited(request, 30, 60000, origin);
          if (limited) return limited;

          if (!isInternalAuth(request, env.INTERNAL_AUTH_SECRET)) {
            return json({ error: "Internal authentication required" }, 401, origin);
          }

          const { encrypted } = (await request.json()) as { encrypted: string };
          if (!encrypted || typeof encrypted !== "string") {
            return json({ error: "Encrypted text is required" }, 400, origin);
          }

          const plaintext = await decrypt(encrypted, env.ENCRYPTION_KEY);
          return json({ plaintext }, 200, origin);
        }

        if (path === "/api/general/is-encrypted" && request.method === "POST") {
          const limited = isRateLimited(request, 30, 60000, origin);
          if (limited) return limited;

          const { text } = (await request.json()) as { text: string };
          if (!text || typeof text !== "string") {
            return json({ error: "Text is required" }, 400, origin);
          }

          return json({ isEncrypted: isEncrypted(text) }, 200, origin);
        }

        if (path === "/api/general/log-error" && request.method === "POST") {
          const limited = isRateLimited(request, 10, 60000, origin);
          if (limited) return limited;

          const body = (await request.json()) as {
            level?: unknown;
            category?: unknown;
            message?: unknown;
            metadata?: unknown;
          };

          if (!body.message || typeof body.message !== "string") {
            return json({ error: "message is required" }, 400, origin);
          }

          const level =
            typeof body.level === "string" && VALID_LOG_LEVELS.has(body.level.toLowerCase())
              ? body.level.toLowerCase()
              : "error";
          const category =
            typeof body.category === "string" && body.category.trim()
              ? body.category.trim().slice(0, 50)
              : "client";
          const message = body.message.trim().slice(0, 2000);
          let metadata: Record<string, unknown> | undefined;
          if (body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)) {
            const serialized = JSON.stringify(body.metadata);
            if (serialized.length <= 16_384) {
              metadata = body.metadata as Record<string, unknown>;
            }
          }

          await env.AGASEKE_LOG_QUEUE.send({
            kind: "log",
            level,
            category,
            message,
            metadata,
          });
          return json({ success: true, queued: true }, 200, origin);
        }

        if (path === "/api/general/notification" && request.method === "POST") {
          const limited = isRateLimited(request, 20, 60000, origin);
          if (limited) return limited;

          const internal = isInternalAuth(request, env.INTERNAL_AUTH_SECRET);
          let callerUid = "internal";
          if (!internal) {
            const auth = await requireAuth(request, env.FIREBASE_API_KEY, env.FIREBASE_PROJECT_ID);
            if (auth instanceof Response) return auth;
            callerUid = auth.uid;
          }

          const body = (await request.json()) as {
            userId?: unknown;
            type?: unknown;
            title?: unknown;
            message?: unknown;
            link?: unknown;
            actorName?: unknown;
            actorId?: unknown;
            metadata?: Record<string, unknown>;
          };

          if (
            typeof body.userId !== "string" ||
            !body.userId.trim() ||
            typeof body.type !== "string" ||
            !body.type.trim() ||
            typeof body.title !== "string" ||
            !body.title.trim() ||
            typeof body.message !== "string" ||
            !body.message.trim()
          ) {
            return json({ error: "userId, type, title, and message are required" }, 400, origin);
          }

          const targetUserId = body.userId.trim();
          const notifType = body.type.trim();
          const safeLink = sanitizeNotificationLink(body.link);

          if (!internal) {
            // Browser callers may only trigger "new_like" notifications for real posts
            // owned by targetUserId and cannot target themselves or forge system alerts.
            if (notifType !== "new_like") {
              return json({ error: "Insufficient permissions" }, 403, origin);
            }
            if (targetUserId === callerUid) {
              return json({ error: "Cannot notify yourself" }, 400, origin);
            }
            const postId =
              body.metadata && typeof body.metadata.postId === "string"
                ? body.metadata.postId.trim()
                : "";
            if (!postId) {
              return json({ error: "metadata.postId is required" }, 400, origin);
            }
            const postDoc = await firestoreGetDoc(env, "creatorContent", postId);
            const postFields = (postDoc?.fields || {}) as Record<
              string,
              { stringValue?: string }
            >;
            const ownerUid =
              postFields.creatorUid?.stringValue ||
              postFields.uid?.stringValue ||
              postFields.creatorId?.stringValue ||
              "";
            if (!postDoc || (ownerUid && ownerUid !== targetUserId)) {
              return json({ error: "Target content not found" }, 403, origin);
            }
          }

          await env.AGASEKE_LOG_QUEUE.send({
            kind: "notification",
            userId: targetUserId,
            type: notifType.slice(0, 64),
            title: body.title.trim().slice(0, 200),
            message: body.message.trim().slice(0, 1000),
            link: safeLink,
            metadata:
              body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
                ? { ...body.metadata, ...(internal ? {} : { actorId: callerUid }) }
                : undefined,
          });
          return json({ success: true, queued: true }, 200, origin);
        }

        return json({ error: "Not found" }, 404, origin);
      } catch {
        console.error("General worker error:", request.method, url.pathname);
        return json({ error: "Internal server error" }, 500, origin);
      }
    } finally {
      drainPending(ctx);
    }
  },

  async queue(batch: MessageBatch<QueueJob>, env: Env) {
    for (const message of batch.messages) {
      const job = message.body;
      try {
        if (job.kind === "log") {
          await logError(
            env as unknown as Record<string, string>,
            job.level,
            job.category,
            job.message,
            job.metadata,
          );
        } else {
          const now = new Date().toISOString();
          const fields: Record<string, unknown> = {
            userId: { stringValue: job.userId },
            type: { stringValue: job.type },
            title: { stringValue: job.title.slice(0, 200) },
            message: { stringValue: job.message.slice(0, 1000) },
            read: { booleanValue: false },
            createdAt: { timestampValue: now },
          };

          if (job.link) fields.link = { stringValue: job.link };
          if (job.metadata) {
            fields.metadata = { stringValue: JSON.stringify(job.metadata).slice(0, 5000) };
          }

          await firestorePost(env, `notifications`, { fields });
        }
      } catch (err) {
        console.error("General worker queue processing error:", err);
        message.retry();
      }
    }

    await flushPending();
  },
};