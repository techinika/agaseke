import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const WORKER_AUDIT_PATH = "../../workers/comms/src/audit.ts";

describe("performance optimizations", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("worker audit skips routine OK and GET 404 misses, avoids self-auditing activityLogs, and reuses caller Bearer tokens on failures", async () => {
    const fetchCalls: Array<{ url: string; method?: string; auth?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      fetchCalls.push({
        url,
        method: init?.method || "GET",
        auth: headers.Authorization || headers.authorization,
      });

      if (url.includes("/documents/creators/missing")) {
        return new Response("Not found", { status: 404 });
      }
      if (url.includes("/documents/transactions/fail")) {
        return new Response("Permission denied", { status: 403 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { auditedFetch, flushPending } = await import(
      /* @vite-ignore */ WORKER_AUDIT_PATH
    );

    const env = {
      FIREBASE_PROJECT_ID: "agaseke-test",
      FIREBASE_CLIENT_EMAIL: "worker@test.iam.gserviceaccount.com",
      FIREBASE_PRIVATE_KEY: "unused-when-caller-token-reused",
    };

    await auditedFetch(
      env,
      "GET",
      "creators/aline",
      "https://firestore.googleapis.com/v1/projects/agaseke-test/databases/(default)/documents/creators/aline",
      { headers: { Authorization: "Bearer caller-tok" } },
    );
    await auditedFetch(
      env,
      "GET",
      "creators/missing",
      "https://firestore.googleapis.com/v1/projects/agaseke-test/databases/(default)/documents/creators/missing",
      { headers: { Authorization: "Bearer caller-tok" } },
    );
    await auditedFetch(
      env,
      "POST",
      "activityLogs",
      "https://firestore.googleapis.com/v1/projects/agaseke-test/databases/(default)/documents/activityLogs",
      { method: "POST", headers: { Authorization: "Bearer caller-tok" } },
    );
    await auditedFetch(
      env,
      "POST",
      "transactions/fail",
      "https://firestore.googleapis.com/v1/projects/agaseke-test/databases/(default)/documents/transactions/fail",
      { method: "POST", headers: { Authorization: "Bearer caller-tok" } },
    );

    await flushPending();

    const auditPosts = fetchCalls.filter(
      (c) => c.url.endsWith("/documents/activityLogs") && c.method === "POST",
    );
    expect(auditPosts).toHaveLength(2);
    expect(auditPosts[1].auth).toBe("Bearer caller-tok");
  });

  it("referenceCache deduplicates concurrent reads and caches within TTL", async () => {
    const getDocsMock = vi.fn(async () => ({
      docs: [
        { id: "rwf", data: () => ({ code: "RWF", symbol: "FRw" }) },
        { id: "usd", data: () => ({ code: "USD", symbol: "$" }) },
      ],
    }));

    vi.doMock("@/db/firebase", () => ({ db: {} }));
    vi.doMock("firebase/firestore", () => ({
      collection: vi.fn((_, name: string) => ({ name })),
      orderBy: vi.fn((field: string, dir: string) => ({ field, dir })),
      query: vi.fn((col) => col),
      getDocs: getDocsMock,
    }));

    const {
      fetchCachedCurrencies,
      clearReferenceCache,
      setReferenceCacheTestMode,
    } = await import("@/lib/referenceCache");

    setReferenceCacheTestMode(true);
    clearReferenceCache();

    const [a, b] = await Promise.all([
      fetchCachedCurrencies(),
      fetchCachedCurrencies(),
    ]);
    const c = await fetchCachedCurrencies();

    expect(a).toHaveLength(2);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(getDocsMock).toHaveBeenCalledTimes(1);

    setReferenceCacheTestMode(false);
    clearReferenceCache();
  });

  it("notifications unread counter shares a single listener per userId and falls back cleanly on missing composite index", async () => {
    const onSnapshotMock = vi.fn(
      (
        q: { filters: Array<{ field: string; value: unknown }> },
        onNext: (snap: { size: number; docs: Array<{ data: () => Record<string, unknown> }> }) => void,
        onErr?: (err: Error) => void,
      ) => {
        const hasReadFilter = q.filters.some((f) => f.field === "read");
        if (hasReadFilter) {
          onErr?.(Object.assign(new Error("The query requires an index"), { code: "failed-precondition" }));
        } else {
          onNext({
            size: 3,
            docs: [
              { data: () => ({ read: false }) },
              { data: () => ({ read: true }) },
              { data: () => ({ read: false }) },
            ],
          });
        }
        return vi.fn();
      },
    );

    vi.doMock("@/db/firebase", () => ({ db: {} }));
    vi.doMock("firebase/firestore", () => ({
      collection: vi.fn(() => ({ filters: [] })),
      where: vi.fn((field: string, _op: string, value: unknown) => ({ field, value })),
      orderBy: vi.fn(() => ({})),
      limit: vi.fn(() => ({})),
      doc: vi.fn(),
      updateDoc: vi.fn(),
      getDocs: vi.fn(),
      writeBatch: vi.fn(),
      query: vi.fn((_col, ...parts) => ({
        filters: parts.filter((p) => p && "field" in p),
      })),
      onSnapshot: onSnapshotMock,
    }));

    const { subscribeToUnreadNotificationCount } = await import("@/lib/notifications");
    const countsA: number[] = [];
    const countsB: number[] = [];

    const unsubA = subscribeToUnreadNotificationCount("user-1", (c) => countsA.push(c));
    const unsubB = subscribeToUnreadNotificationCount("user-1", (c) => countsB.push(c));

    expect(countsA).toEqual([2]);
    expect(countsB).toEqual([2]);
    // Primary composite attempt + single fallback listener shared across both subscribers
    expect(onSnapshotMock).toHaveBeenCalledTimes(2);

    unsubA();
    unsubB();
  });

  it("enforces admin auth on GET /api/admin/overview and returns aggregated metrics", async () => {
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi
        .fn()
        .mockResolvedValueOnce(
          NextResponse.json({ error: "Admin required" }, { status: 403 }),
        )
        .mockResolvedValueOnce({ uid: "admin-1", email: "admin@agaseke.me", isAdmin: true }),
    }));
    vi.doMock("@/db/firebaseAdmin", () => ({
      adminDb: {
        collection: (name: string) => ({
          select: () => ({
            get: async () => {
              if (name === "platformIncome") {
                return { docs: [{ data: () => ({ amount: 500, currency: "RWF", createdAt: new Date() }) }] };
              }
              if (name === "profiles") {
                return { docs: [{ data: () => ({ createdAt: new Date() }) }], size: 1 };
              }
              if (name === "payouts") {
                return { docs: [{ data: () => ({ amount: 1000, currency: "RWF", createdAt: new Date() }) }] };
              }
              if (name === "transactions") {
                return {
                  docs: [
                    { data: () => ({ amount: 5000, currency: "RWF", status: "successful", type: "support", createdAt: new Date() }) },
                  ],
                };
              }
              return { docs: [], size: 0 };
            },
          }),
          count: () => ({
            get: async () => ({ data: () => ({ count: 4 }) }),
          }),
          orderBy: () => ({
            limit: () => ({
              get: async () => ({ docs: [] }),
            }),
          }),
          get: async () => {
            if (name === "creators") {
              return {
                size: 1,
                docs: [{ id: "aline", data: () => ({ views: 120, pendingPayout: 2500 }) }],
              };
            }
            return { docs: [], size: 0 };
          },
        }),
      },
    }));

    const { GET } = await import("@/app/api/admin/overview/route");
    const denied = await GET(new NextRequest("https://agaseke.me/api/admin/overview"));
    expect(denied.status).toBe(403);

    const allowed = await GET(new NextRequest("https://agaseke.me/api/admin/overview"));
    expect(allowed.status).toBe(200);
    const body = (await allowed.json()) as {
      stats: {
        incomeByCurrency: Record<string, number>;
        transactionsByCurrency: Record<string, number>;
        totalSupports: number;
      };
    };
    expect(body.stats.incomeByCurrency.RWF).toBe(500);
    expect(body.stats.transactionsByCurrency.RWF).toBe(5000);
    expect(body.stats.totalSupports).toBe(4);
  });

  it("uses batched getAll creator lookups on /api/admin/transactions fast-path", async () => {
    const getAllMock = vi.fn(async () => [
      { id: "aline", exists: true, data: () => ({ name: "Aline Uwase" }) },
    ]);

    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () => ({
        uid: "admin-1",
        email: "admin@agaseke.me",
        isAdmin: true,
      })),
    }));
    vi.doMock("@/db/firebaseAdmin", () => ({
      adminDb: {
        getAll: getAllMock,
        collection: (name: string) => {
          if (name === "creators") {
            return {
              doc: (id: string) => ({ id }),
            };
          }
          const txRow = {
            id: "tx-1",
            data: () => ({
              ref: "AGS-1",
              type: "support",
              status: "successful",
              amount: 2000,
              currency: "RWF",
              creatorId: "aline",
              createdAt: new Date("2026-12-01T10:00:00.000Z"),
            }),
          };
          const makeTxQuery = (isWhere = false) => ({
            where: () => makeTxQuery(true),
            select: () => ({
              get: async () => ({ docs: isWhere ? [] : [txRow] }),
              orderBy: () => makeTxQuery(isWhere),
            }),
            orderBy: () => makeTxQuery(isWhere),
            offset: () => makeTxQuery(isWhere),
            limit: () => makeTxQuery(isWhere),
            get: async () => ({ docs: isWhere ? [] : [txRow] }),
            count: () => ({
              get: async () => ({ data: () => ({ count: 1 }) }),
            }),
          });
          return makeTxQuery();
        },
      },
    }));

    const { GET } = await import("@/app/api/admin/transactions/route");
    const res = await GET(
      new NextRequest("https://agaseke.me/api/admin/transactions?page=1&pageSize=25"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      transactions: Array<{ creatorName: string }>;
      total: number;
    };
    expect(body.total).toBe(1);
    expect(body.transactions[0].creatorName).toBe("Aline Uwase");
    expect(getAllMock).toHaveBeenCalledTimes(1);
  });
});
