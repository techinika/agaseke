import { describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import {
  computeNoticeExpiresAt,
  isNoticeExpired,
  isNoticeVisibleToUser,
  sanitizeNoticeUrl,
  type SystemNotice,
} from "@/lib/notices";

describe("system notices helpers", () => {
  it("sanitizes action URLs safely", () => {
    expect(sanitizeNoticeUrl("/creator/verify")).toBe("/creator/verify");
    expect(sanitizeNoticeUrl("https://agaseke.me/explore")).toBe(
      "https://agaseke.me/explore",
    );
    expect(sanitizeNoticeUrl("//evil.com/phish")).toBeNull();
    expect(sanitizeNoticeUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeNoticeUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
  });

  it("computes expiration timestamps and detects expired notices", () => {
    const startMs = Date.UTC(2026, 10, 1, 12, 0, 0);
    const startDate = new Date(startMs);
    const expires24h = computeNoticeExpiresAt("24h", undefined, startDate);
    expect(expires24h).toBe(new Date(startMs + 24 * 60 * 60 * 1000).toISOString());
    expect(computeNoticeExpiresAt("never", undefined, startDate)).toBeNull();

    expect(
      isNoticeExpired(new Date(startMs - 1000).toISOString(), startMs),
    ).toBe(true);
    expect(
      isNoticeExpired(new Date(startMs + 60_000).toISOString(), startMs),
    ).toBe(false);
    expect(isNoticeExpired(null, startMs)).toBe(false);
  });

  it("filters notices by active status, expiry, audience, and user dismissal", () => {
    const nowMs = Date.UTC(2026, 10, 1, 12, 0, 0);
    const base: SystemNotice = {
      id: "notice-1",
      title: "Action required",
      description: "Complete your payout settings.",
      audience: "creators",
      actionType: "link",
      actionLabel: "Review payouts",
      actionUrl: "/creator/payouts",
      durationPreset: "7d",
      active: true,
      expiresAt: new Date(nowMs + 86_400_000).toISOString(),
      createdAt: new Date(nowMs - 10_000).toISOString(),
      updatedAt: null,
    };

    expect(isNoticeVisibleToUser(base, { isCreator: true, nowMs })).toBe(true);
    expect(isNoticeVisibleToUser(base, { isCreator: false, nowMs })).toBe(false);
    expect(
      isNoticeVisibleToUser(base, {
        isCreator: true,
        dismissedIds: new Set(["notice-1"]),
        nowMs,
      }),
    ).toBe(false);
    expect(
      isNoticeVisibleToUser(
        { ...base, audience: "all" },
        { isCreator: false, nowMs },
      ),
    ).toBe(true);
    expect(
      isNoticeVisibleToUser(
        { ...base, active: false },
        { isCreator: true, nowMs },
      ),
    ).toBe(false);
  });
});

describe("notices API handlers", () => {
  it("enforces admin auth on /api/admin/notices POST and creates a valid notice", async () => {
    vi.resetModules();
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () =>
        NextResponse.json({ error: "Admin access required" }, { status: 403 }),
      ),
      requireAuth: vi.fn(),
      getOptionalAuth: vi.fn(),
    }));

    const { POST: unauthorizedPost } = await import("@/app/api/admin/notices/route");
    const deniedRes = await unauthorizedPost(
      new NextRequest("http://localhost/api/admin/notices", {
        method: "POST",
        body: JSON.stringify({ title: "Hi", description: "World" }),
      }),
    );
    expect(deniedRes.status).toBe(403);

    vi.resetModules();
    const addedDocs: Record<string, unknown>[] = [];
    vi.doMock("@/db/firebaseAdmin", () => ({
      admin: {
        firestore: {
          FieldValue: {
            serverTimestamp: () => "SERVER_TS",
            arrayUnion: (v: unknown) => v,
          },
        },
      },
      adminDb: {
        collection: () => ({
          doc: () => ({
            id: "notice_created_1",
            set: vi.fn(async (data: Record<string, unknown>) => {
              addedDocs.push(data);
            }),
            get: vi.fn(async () => ({
              id: "notice_created_1",
              data: () => addedDocs[0] || {},
            })),
          }),
        }),
      },
    }));
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () => ({
        uid: "admin-1",
        email: "admin@agaseke.me",
        isAdmin: true,
      })),
      requireAuth: vi.fn(),
      getOptionalAuth: vi.fn(),
    }));

    const { POST } = await import("@/app/api/admin/notices/route");
    const badUrlRes = await POST(
      new NextRequest("http://localhost/api/admin/notices", {
        method: "POST",
        body: JSON.stringify({
          title: "Bad link",
          description: "Testing unsafe URL",
          actionType: "link",
          actionUrl: "javascript:alert(1)",
        }),
      }),
    );
    expect(badUrlRes.status).toBe(400);

    const okRes = await POST(
      new NextRequest("http://localhost/api/admin/notices", {
        method: "POST",
        body: JSON.stringify({
          title: "Complete your payout setup",
          description: "Verify your mobile money number before Friday.",
          audience: "creators",
          actionType: "link",
          actionLabel: "Update payouts",
          actionUrl: "/creator/payouts",
          durationPreset: "7d",
        }),
      }),
    );
    const json = (await okRes.json()) as Record<string, unknown>;
    expect(okRes.status).toBe(201);
    expect(json.ok).toBe(true);
    expect(addedDocs[0].audience).toBe("creators");
    expect(addedDocs[0].actionUrl).toBe("/creator/payouts");

    vi.doUnmock("@/db/firebaseAdmin");
    vi.doUnmock("@/lib/authMiddleware");
  });

  it("persists per-user notice dismissal via /api/notices/dismiss", async () => {
    vi.resetModules();
    const setCalls: Array<{ path: string; data: Record<string, unknown> }> = [];
    vi.doMock("@/db/firebaseAdmin", () => ({
      admin: {
        firestore: {
          FieldValue: {
            serverTimestamp: () => "TS",
            arrayUnion: (v: string) => ({ __arrayUnion: v }),
          },
        },
      },
      adminDb: {
        collection: (col: string) => ({
          doc: (id: string) => ({
            set: vi.fn(async (data: Record<string, unknown>) => {
              setCalls.push({ path: `${col}/${id}`, data });
            }),
          }),
        }),
      },
    }));
    vi.doMock("@/lib/authMiddleware", () => ({
      verifyAuthToken: vi.fn(async () => ({
        uid: "user-99",
        email: "user@example.com",
      })),
    }));

    const { POST } = await import("@/app/api/notices/dismiss/route");
    const res = await POST(
      new NextRequest("http://localhost/api/notices/dismiss", {
        method: "POST",
        body: JSON.stringify({ noticeId: "notice_123" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(setCalls[0].path).toBe("profiles/user-99");
    expect(setCalls[0].data.dismissedNotices).toEqual({
      __arrayUnion: "notice_123",
    });

    vi.doUnmock("@/db/firebaseAdmin");
    vi.doUnmock("@/lib/authMiddleware");
  });
});
