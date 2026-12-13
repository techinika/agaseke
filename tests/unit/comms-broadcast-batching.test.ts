import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFirestorePost } = vi.hoisted(() => ({
  mockFirestorePost: vi.fn(),
}));

vi.mock("../../workers/comms/src/firestore", () => ({
  firestorePost: (...args: unknown[]) => mockFirestorePost(...args),
  firestoreGet: vi.fn().mockResolvedValue(null),
  firestorePatch: vi.fn().mockResolvedValue({}),
  firestoreQuery: vi.fn().mockResolvedValue([]),
  extractFirestoreDocument: (f: Record<string, unknown>) => f,
}));

vi.mock("../../workers/comms/src/logger", () => ({
  logEmailSend: vi.fn().mockResolvedValue(undefined),
}));

interface EmailQueueMessage {
  purpose: string;
  to: string[];
  data: Record<string, unknown>;
  recipientMeta?: Record<string, { name?: string; handle?: string }>;
  retryHop?: number;
}

interface CommsWorkerLike {
  fetch: (request: Request, env: Record<string, unknown>, ctx: unknown) => Promise<Response>;
  queue: (batch: unknown, env: Record<string, unknown>) => Promise<void>;
}

async function loadCommsWorker(): Promise<CommsWorkerLike> {
  const workerPath = new URL("../../workers/comms/src/index.ts", import.meta.url).pathname;
  const mod = (await import(/* @vite-ignore */ workerPath)) as unknown as {
    default: CommsWorkerLike;
  };
  return mod.default;
}

function makeQueue() {
  const sentMessages: EmailQueueMessage[] = [];
  const acked: number[] = [];
  const retried: number[] = [];

  return {
    sentMessages,
    acked,
    retried,
    binding: {
      send: vi.fn(async (msg: EmailQueueMessage) => {
        sentMessages.push(msg);
      }),
      sendBatch: vi.fn(async (batch: Array<{ body: EmailQueueMessage }>) => {
        for (const item of batch) {
          sentMessages.push(item.body);
        }
      }),
    },
    buildBatch() {
      return {
        queue: "agaseke-email-queue",
        messages: sentMessages.map((body, idx) => ({
          id: `msg-${idx}`,
          timestamp: new Date(),
          body,
          attempts: 1,
          ack: () => acked.push(idx),
          retry: () => retried.push(idx),
        })),
        ackAll: vi.fn(),
        retryAll: vi.fn(),
      };
    },
  };
}

function makeEnv(queueBinding: ReturnType<typeof makeQueue>["binding"]): Record<string, unknown> {
  return {
    FIREBASE_API_KEY: "firebase-api-key",
    FIREBASE_PROJECT_ID: "agaseke4creators",
    FIREBASE_CLIENT_EMAIL: "svc@agaseke4creators.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: "private-key",
    FROM_EMAIL: "no-reply@mail.agaseke.me",
    FROM_NAME: "Agaseke",
    APP_URL: "https://agaseke.me",
    ASSETS_URL: "https://agaseke.me",
    AWS_ACCESS_KEY_ID: "AKIA1234567890EXAMPLE",
    AWS_SECRET_ACCESS_KEY: "secret-key-for-sigv4-signing-tests",
    AWS_REGION: "eu-north-1",
    INTERNAL_AUTH_SECRET: "super-secret-internal-auth-token",
    AGASEKE_EMAIL_QUEUE: queueBinding,
  };
}

describe("comms worker broadcast chunking and SES resilience", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    mockFirestorePost.mockResolvedValue({});
  });

  it("splits >100 broadcast recipients into chunked queue messages without leaking giant arrays and delivers all valid recipients even if one rejects", async () => {
    const commsWorker = await loadCommsWorker();
    const q = makeQueue();
    const env = makeEnv(q.binding);
    const ctx = {
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
    };

    const recipients = Array.from({ length: 245 }, (_, i) => ({
      uid: `u-${i}`,
      email: i === 120 ? "bounced@invalid-recipient.test" : `user${i}@example.com`,
      name: `User ${i}`,
    }));

    const postRes = await commsWorker.fetch(
      new Request("https://comms.api.agaseke.me/", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Internal-Auth": String(env.INTERNAL_AUTH_SECRET),
        },
        body: JSON.stringify({
          purpose: "broadcast",
          data: {
            recipients,
            recipientIds: recipients.map((r) => r.uid),
            subject: "Hello [NAME]",
            message: "Platform update",
            htmlMessage: "<p>Platform update</p>",
          },
        }),
      }),
      env,
      ctx,
    );

    expect(postRes.status).toBe(200);
    const postJson = (await postRes.json()) as {
      success: boolean;
      recipientCount: number;
      queued: boolean;
    };
    expect(postJson).toMatchObject({
      success: true,
      recipientCount: 245,
      queued: true,
    });

    // 245 recipients / 20 per queue chunk = 13 queue messages
    expect(q.sentMessages).toHaveLength(13);
    expect(q.sentMessages[0].to).toHaveLength(20);
    expect(q.sentMessages[12].to).toHaveLength(5);
    expect(q.sentMessages[0].data.recipients).toBeUndefined();
    expect(q.sentMessages[0].data.recipientIds).toBeUndefined();
    expect(Object.keys(q.sentMessages[0].recipientMeta || {})).toHaveLength(20);

    const delivered: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const parsed = JSON.parse(String(init?.body)) as {
          Destination: { ToAddresses: string[] };
        };
        const addr = parsed.Destination.ToAddresses[0];
        if (addr === "bounced@invalid-recipient.test") {
          return new Response(
            JSON.stringify({ message: "Email address is suppressed." }),
            {
              status: 400,
              headers: { "x-amzn-errortype": "MessageRejected" },
            },
          );
        }
        delivered.push(addr);
        return new Response(JSON.stringify({ MessageId: `ses-${delivered.length}` }), {
          status: 200,
        });
      }),
    );

    const batch = q.buildBatch();
    await commsWorker.queue(batch as unknown as Parameters<typeof commsWorker.queue>[0], env);

    // Every single one of the other 244 recipients received the email; nothing stopped at 100
    expect(delivered).toHaveLength(244);
    expect(q.acked).toHaveLength(13);
    expect(q.retried).toHaveLength(0);
  });

  it("retries transient 429 throttling and re-enqueues only transient failures without duplicating delivered recipients", async () => {
    const commsWorker = await loadCommsWorker();
    const q = makeQueue();
    const env = makeEnv(q.binding);

    // Simulate a single chunk of 3 users where userA succeeds immediately,
    // userB recovers on retry after a 429, and userC stays 429 across retries.
    q.sentMessages.push({
      purpose: "broadcast",
      to: ["a@example.com", "b@example.com", "c@example.com"],
      data: {
        subject: "Update",
        message: "Body",
        htmlMessage: "<p>Body</p>",
      },
      recipientMeta: {
        "a@example.com": { name: "Alice" },
        "b@example.com": { name: "Bob" },
        "c@example.com": { name: "Charlie" },
      },
    });

    const attemptsByEmail: Record<string, number> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const parsed = JSON.parse(String(init?.body)) as {
          Destination: { ToAddresses: string[] };
        };
        const addr = parsed.Destination.ToAddresses[0];
        attemptsByEmail[addr] = (attemptsByEmail[addr] || 0) + 1;

        if (addr === "b@example.com" && attemptsByEmail[addr] === 1) {
          return new Response(JSON.stringify({ message: "Maximum sending rate exceeded." }), {
            status: 429,
            headers: { "x-amzn-errortype": "Throttling" },
          });
        }
        if (addr === "c@example.com") {
          return new Response(JSON.stringify({ message: "Maximum sending rate exceeded." }), {
            status: 429,
            headers: { "x-amzn-errortype": "Throttling" },
          });
        }
        return new Response(JSON.stringify({ MessageId: `ok-${addr}` }), { status: 200 });
      }),
    );

    const batch = q.buildBatch();
    // Clear sentMessages before queue() so we can inspect any re-enqueued partial retry message
    q.sentMessages.length = 0;

    await commsWorker.queue(batch as unknown as Parameters<typeof commsWorker.queue>[0], env);

    expect(attemptsByEmail["a@example.com"]).toBe(1);
    expect(attemptsByEmail["b@example.com"]).toBe(2);
    expect(attemptsByEmail["c@example.com"]).toBe(3);

    // Original message was acked and ONLY c@example.com was re-enqueued (retryHop: 1)
    expect(q.acked).toEqual([0]);
    expect(q.retried).toEqual([]);
    expect(q.sentMessages).toHaveLength(1);
    expect(q.sentMessages[0].to).toEqual(["c@example.com"]);
    expect(q.sentMessages[0].retryHop).toBe(1);
  });
});
