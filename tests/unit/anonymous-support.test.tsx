import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { User } from "firebase/auth";

const {
  mockAdminDbCollection,
  mockVerifyIdToken,
  mockStartMomoSupport,
  mockStartCardSupport,
  mockPollSupportTransaction,
  mockWatchSupportTransaction,
  mockCancelTransaction,
  mockFetchSupportConfig,
  mockSignInSupporter,
  mockCompleteSupporterRedirect,
  mockWorkerApplyPayment,
  mockWorkerFirestoreGet,
  mockWorkerFirestorePatch,
  mockWorkerCreateNotification,
} = vi.hoisted(() => ({
  mockAdminDbCollection: vi.fn(),
  mockVerifyIdToken: vi.fn(),
  mockStartMomoSupport: vi.fn(),
  mockStartCardSupport: vi.fn(),
  mockPollSupportTransaction: vi.fn(),
  mockWatchSupportTransaction: vi.fn(),
  mockCancelTransaction: vi.fn(),
  mockFetchSupportConfig: vi.fn(),
  mockSignInSupporter: vi.fn(),
  mockCompleteSupporterRedirect: vi.fn(),
  mockWorkerApplyPayment: vi.fn(),
  mockWorkerFirestoreGet: vi.fn(),
  mockWorkerFirestorePatch: vi.fn(),
  mockWorkerCreateNotification: vi.fn(),
}));

vi.mock("@/db/firebaseAdmin", () => ({
  adminDb: {
    collection: mockAdminDbCollection,
  },
  adminAuth: {
    verifyIdToken: mockVerifyIdToken,
  },
}));

vi.mock("@/features/support/api", () => ({
  fetchSupportConfig: mockFetchSupportConfig,
  startMomoSupport: mockStartMomoSupport,
  startCardSupport: mockStartCardSupport,
  pollSupportTransaction: mockPollSupportTransaction,
  watchSupportTransaction: mockWatchSupportTransaction,
}));

vi.mock("@/features/support/signIn", () => ({
  signInSupporter: mockSignInSupporter,
  completeSupporterRedirect: mockCompleteSupporterRedirect,
}));

vi.mock("@/lib/paymentsService", () => ({
  cancelTransaction: mockCancelTransaction,
}));

vi.mock("@/workers/support/src/firestore", () => ({
  extractFirestoreDocument: (fields: Record<string, unknown>) => fields,
  firestoreApplyPayment: mockWorkerApplyPayment,
  firestoreGet: mockWorkerFirestoreGet,
  firestorePatch: mockWorkerFirestorePatch,
}));

vi.mock("@/workers/support/src/logger", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/workers/support/src/adminNotifications", () => ({
  createNotification: mockWorkerCreateNotification,
}));

import { POST as initiateSupportFallback } from "@/app/api/payments/support/initiate/route";
import { GET as getPublicStatus } from "@/app/api/payments/transactions/status/route";
import { POST as cancelTxRoute } from "@/app/api/payments/transactions/cancel/route";
import { SupportSheet } from "@/features/support/components/SupportSheet";
import { StatusStep } from "@/features/support/components/StatusStep";
import type { SupportCreator } from "@/features/support/types";

async function loadWorkerModule<T>(relPath: string): Promise<T> {
  return (await import(/* @vite-ignore */ relPath)) as T;
}

const CREATOR: SupportCreator = {
  uid: "creator-uid-1",
  handle: "aline",
  name: "Aline Uwase",
  currency: "RWF",
  storeEnabled: true,
  giveawayEnabled: false,
  gatheringsEnabled: false,
  communityEnabled: true,
  bookingEnabled: false,
};

const SIGNED_IN_USER = {
  uid: "supporter-uid-99",
  email: "supporter@example.com",
  displayName: "Pat Supporter",
} as unknown as User;

describe("support worker callback anonymous handling", () => {
  const supportEnv = {
    COMMS_WORKER_URL: "https://comms.example.com",
    INTERNAL_AUTH_SECRET: "internal-secret",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    mockWorkerApplyPayment.mockResolvedValue("applied");
    mockWorkerFirestorePatch.mockResolvedValue({});
    mockWorkerCreateNotification.mockResolvedValue(undefined);
    mockWorkerFirestoreGet.mockImplementation(async (_env: unknown, path: string) => {
      if (path === "creators/aline") {
        return {
          fields: {
            email: "creator@example.com",
            name: "Aline Uwase",
            supportThankYouEnabled: true,
          },
        };
      }
      if (path === "profiles/creator-uid-1") {
        return {
          fields: { email: "creator@example.com" },
        };
      }
      if (path === "profiles/supporter-uid-99") {
        return {
          fields: { email: "supporter@example.com", displayName: "Pat Supporter" },
        };
      }
      return null;
    });
  });

  it("writes anonymous support without PII and never dispatches support_thank_you for guest or signed-in anonymous payments", async () => {
    const { handleSupportCallback } = await loadWorkerModule<{
      handleSupportCallback: (
        env: Record<string, unknown>,
        body: Record<string, unknown>,
      ) => Promise<{ received: boolean }>;
    }>("../../workers/support/src/services/callback");
    const emailPayloads: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.body) {
        emailPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    await handleSupportCallback(supportEnv, {
      paymentRef: "PP-ANON-GUEST-1",
      paymentMethod: "momo",
      totalAmount: 1000,
      platformShare: 100,
      creatorShare: 900,
      referralShare: 0,
      txData: {
        creatorId: "aline",
        creatorUid: "creator-uid-1",
        currency: "RWF",
        supporterId: "anonymous",
        anonymous: true,
        phone: "0781234567",
        buyerEmail: "should-never-email@example.com",
        message: "Great work!",
      },
    });

    const firstApplyOptions = mockWorkerApplyPayment.mock.calls[0]?.[4] as {
      documents: Array<{ path: string; fields: Record<string, unknown> }>;
    };
    const firstIncrements = mockWorkerApplyPayment.mock.calls[0]?.[2] as Array<{ path: string }>;
    const supportDoc = firstApplyOptions.documents.find((d) =>
      d.path.startsWith("supportedCreators/"),
    );
    expect(supportDoc?.path).toBe("supportedCreators/PP-ANON-GUEST-1_anon");
    expect(supportDoc?.fields.supporterId).toEqual({ nullValue: null });
    expect(supportDoc?.fields.supporterPhoneNumber).toEqual({ stringValue: "" });
    expect(supportDoc?.fields.anonymous).toEqual({ booleanValue: true });
    expect(firstIncrements.some((inc) => inc.path.startsWith("profiles/"))).toBe(false);
    expect(mockWorkerFirestorePatch).not.toHaveBeenCalled();

    expect(emailPayloads).toHaveLength(1);
    expect(emailPayloads[0].purpose).toBe("support_received");
    expect((emailPayloads[0].data as Record<string, unknown>).supporterName).toBe(
      "An anonymous supporter",
    );

    emailPayloads.length = 0;
    vi.clearAllMocks();
    mockWorkerApplyPayment.mockResolvedValue("applied");
    mockWorkerFirestoreGet.mockResolvedValue({
      fields: { email: "creator@example.com", supportThankYouEnabled: true },
    });

    await handleSupportCallback(supportEnv, {
      paymentRef: "PP-ANON-SIGNEDIN-2",
      paymentMethod: "momo",
      totalAmount: 2000,
      platformShare: 200,
      creatorShare: 1800,
      referralShare: 0,
      txData: {
        creatorId: "aline",
        creatorUid: "creator-uid-1",
        currency: "RWF",
        supporterId: "supporter-uid-99",
        anonymous: true,
        phone: "0781234567",
        buyerEmail: "supporter@example.com",
      },
    });

    expect(mockWorkerFirestorePatch).not.toHaveBeenCalled();
    expect(emailPayloads).toHaveLength(1);
    expect(emailPayloads[0].purpose).toBe("support_received");
    expect(emailPayloads.some((p) => p.purpose === "support_thank_you")).toBe(false);
  });

  it("still dispatches support_thank_you for non-anonymous signed-in support", async () => {
    const { handleSupportCallback } = await loadWorkerModule<{
      handleSupportCallback: (
        env: Record<string, unknown>,
        body: Record<string, unknown>,
      ) => Promise<{ received: boolean }>;
    }>("../../workers/support/src/services/callback");
    const emailPayloads: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.body) {
        emailPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    await handleSupportCallback(supportEnv, {
      paymentRef: "PP-PUBLIC-1",
      paymentMethod: "momo",
      totalAmount: 1500,
      platformShare: 150,
      creatorShare: 1350,
      referralShare: 0,
      txData: {
        creatorId: "aline",
        creatorUid: "creator-uid-1",
        currency: "RWF",
        supporterId: "supporter-uid-99",
        anonymous: false,
        buyerEmail: "supporter@example.com",
        supporterName: "Pat Supporter",
      },
    });

    expect(mockWorkerFirestorePatch).toHaveBeenCalledTimes(1);
    expect(emailPayloads.map((p) => p.purpose)).toEqual([
      "support_received",
      "support_thank_you",
    ]);
  });
});

describe("Next.js anonymous payment API routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    process.env.PAYPACK_CLIENT_ID = "pp-id";
    process.env.PAYPACK_CLIENT_SECRET = "pp-secret";
  });

  it("GET /api/payments/transactions/status returns non-PII status and rejects invalid refs", async () => {
    const badReq = new NextRequest("http://localhost:3000/api/payments/transactions/status?ref=ab", {
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    const badRes = await getPublicStatus(badReq);
    expect(badRes.status).toBe(400);

    mockAdminDbCollection.mockImplementation(() => ({
      doc: () => ({
        get: vi.fn().mockResolvedValue({
          exists: true,
          data: () => ({
            ref: "TX-PUBLIC-STATUS-1",
            status: "successful",
            amount: 3000,
            currency: "rwf",
            type: "support",
            anonymous: true,
            creatorId: "aline",
            phone: "0781234567",
            buyerEmail: "private@example.com",
            guestTokenHash: "secret-hash",
          }),
        }),
      }),
    }));

    const okReq = new NextRequest(
      "http://localhost:3000/api/payments/transactions/status?ref=TX-PUBLIC-STATUS-1",
      { headers: { "x-forwarded-for": "203.0.113.11" } },
    );
    const okRes = await getPublicStatus(okReq);
    expect(okRes.status).toBe(200);
    const json = (await okRes.json()) as Record<string, unknown>;
    expect(json).toEqual({
      ref: "TX-PUBLIC-STATUS-1",
      status: "successful",
      amount: 3000,
      currency: "RWF",
      type: "support",
      anonymous: true,
      creatorId: "aline",
    });
    expect(json.phone).toBeUndefined();
    expect(json.buyerEmail).toBeUndefined();
    expect(json.guestTokenHash).toBeUndefined();
  });

  it("POST /api/payments/transactions/cancel verifies guestToken hash for anonymous cancellation", async () => {
    const token = "guest-cancel-token-xyz";
    const tokenHash = crypto.createHash("sha256").update(token, "utf8").digest("hex");
    const mockTxUpdate = vi.fn().mockResolvedValue(undefined);
    const txDocData = {
      ref: "TX-GUEST-CANCEL-1",
      supporterId: "anonymous",
      anonymous: true,
      guestTokenHash: tokenHash,
      status: "pending",
    };

    mockAdminDbCollection.mockImplementation(() => ({
      where: () => ({
        limit: () => ({
          get: vi.fn().mockResolvedValue({
            empty: false,
            docs: [
              {
                id: "TX-GUEST-CANCEL-1",
                data: () => txDocData,
              },
            ],
          }),
        }),
      }),
      doc: () => ({
        get: vi.fn().mockResolvedValue({
          exists: true,
          id: "TX-GUEST-CANCEL-1",
          data: () => txDocData,
        }),
        update: mockTxUpdate,
      }),
    }));

    const missingTokenRes = await cancelTxRoute(
      new NextRequest("http://localhost:3000/api/payments/transactions/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ref: "TX-GUEST-CANCEL-1" }),
      }),
    );
    expect(missingTokenRes.status).toBe(401);

    const wrongTokenRes = await cancelTxRoute(
      new NextRequest("http://localhost:3000/api/payments/transactions/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ref: "TX-GUEST-CANCEL-1", guestToken: "wrong" }),
      }),
    );
    expect(wrongTokenRes.status).toBe(403);
    expect(mockTxUpdate).not.toHaveBeenCalled();

    const okRes = await cancelTxRoute(
      new NextRequest("http://localhost:3000/api/payments/transactions/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ref: "TX-GUEST-CANCEL-1", guestToken: token }),
      }),
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ ref: "TX-GUEST-CANCEL-1", status: "cancelled" });
    expect(mockTxUpdate).toHaveBeenCalledTimes(1);
  });

  it("POST /api/payments/support/initiate supports anonymous MoMo fallback and strips PII", async () => {
    const savedTxDoc = vi.fn().mockResolvedValue(undefined);
    const attemptCreate = vi.fn().mockResolvedValue(undefined);
    const attemptSet = vi.fn().mockResolvedValue(undefined);

    mockAdminDbCollection.mockImplementation((name: string) => {
      if (name === "creators") {
        return {
          doc: () => ({
            get: vi.fn().mockResolvedValue({
              exists: true,
              data: () => ({ uid: "creator-uid-1", currency: "RWF" }),
            }),
          }),
        };
      }
      if (name === "currencies") {
        return {
          where: () => ({
            limit: () => ({
              get: vi.fn().mockResolvedValue({
                empty: false,
                docs: [{ data: () => ({ code: "RWF", enabled: true, minSupportAmount: 100 }) }],
              }),
            }),
          }),
        };
      }
      if (name === "profiles") {
        return {
          doc: () => ({
            get: vi.fn().mockResolvedValue({ exists: false, data: () => ({}) }),
          }),
        };
      }
      if (name === "paymentAttempts") {
        return {
          doc: () => ({
            create: attemptCreate,
            set: attemptSet,
          }),
        };
      }
      if (name === "transactions") {
        return {
          doc: () => ({
            set: savedTxDoc,
          }),
        };
      }
      return {};
    });

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: "pp-tok" }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ref: "PAYPACK-NEXT-ANON-1" }), { status: 200 }),
      );

    const storeRejected = await initiateSupportFallback(
      new NextRequest("http://localhost:3000/api/payments/support/initiate", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.20" },
        body: JSON.stringify({
          method: "momo",
          type: "store",
          creatorHandle: "aline",
          amount: 1000,
        }),
      }),
    );
    expect(storeRejected.status).toBe(400);

    const res = await initiateSupportFallback(
      new NextRequest("http://localhost:3000/api/payments/support/initiate", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.21" },
        body: JSON.stringify({
          method: "momo",
          type: "support",
          creatorHandle: "aline",
          amount: 1000,
          currency: "RWF",
          phone: "0781234567",
          email: "should-be-stripped@example.com",
          buyerName: "Should Be Stripped",
        }),
      }),
    );

    expect(res.status).toBe(200);
    const data = (await res.json()) as { ref: string; status: string; guestToken?: string };
    expect(data.ref).toBe("PAYPACK-NEXT-ANON-1");
    expect(data.guestToken).toBeTruthy();

    const stored = savedTxDoc.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(stored.supporterId).toBe("anonymous");
    expect(stored.anonymous).toBe(true);
    expect(stored.guestTokenHash).toBe(
      crypto.createHash("sha256").update(data.guestToken!, "utf8").digest("hex"),
    );
    expect(stored.buyerEmail).toBeUndefined();
    expect(stored.buyerName).toBeUndefined();
    expect(stored.supporterName).toBeUndefined();
  });
});

describe("SupportSheet and StatusStep anonymous support UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockFetchSupportConfig.mockResolvedValue({
      currency: "RWF",
      minAmount: 100,
      creatorShare: 0.9,
    });
    mockWatchSupportTransaction.mockReturnValue(() => undefined);
    mockPollSupportTransaction.mockResolvedValue(null);
    mockStartMomoSupport.mockResolvedValue({
      ref: "PAYPACK-UI-ANON-1",
      guestToken: "guest-ui-token-1",
    });
    mockCancelTransaction.mockResolvedValue({ ref: "PAYPACK-UI-ANON-1", status: "cancelled" });
  });

  it("allows signed-out guests to pay directly, passes guestToken on cancel, and renders anonymous success copy", async () => {
    render(
      <SupportSheet
        open
        onClose={() => undefined}
        creator={CREATOR}
        isLoggedIn={false}
        user={null}
      />,
    );

    fireEvent.change(screen.getByLabelText("Choose an amount", { selector: "input" }), {
      target: { value: "1000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pay 1,000 RWF" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Mobile money number"), {
      target: { value: "078 123 4567" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Pay 1,000 RWF" }));

    await waitFor(() => {
      expect(mockStartMomoSupport).toHaveBeenCalledWith(
        expect.objectContaining({
          creatorHandle: "aline",
          amount: 1000,
          currency: "RWF",
          user: null,
          anonymous: true,
        }),
      );
      expect(screen.getByText("Waiting for confirmation")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancel payment" }));
    await waitFor(() => {
      expect(mockCancelTransaction).toHaveBeenCalledWith(
        "PAYPACK-UI-ANON-1",
        "guest-ui-token-1",
      );
    });
  });

  it("lets signed-in supporters opt to support anonymously via checkbox", async () => {
    render(
      <SupportSheet
        open
        onClose={() => undefined}
        creator={CREATOR}
        isLoggedIn
        user={SIGNED_IN_USER}
      />,
    );

    fireEvent.change(screen.getByLabelText("Choose an amount", { selector: "input" }), {
      target: { value: "1500" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const anonCheckbox = screen.getByRole("checkbox");
    expect(anonCheckbox).not.toBeChecked();
    fireEvent.click(anonCheckbox);
    expect(anonCheckbox).toBeChecked();

    fireEvent.change(screen.getByLabelText("Mobile money number"), {
      target: { value: "078 123 4567" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Pay 1,500 RWF" }));

    await waitFor(() => {
      expect(mockStartMomoSupport).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 1500,
          user: null,
          anonymous: true,
        }),
      );
    });
  });

  it("shows anonymous success copy on StatusStep without thanking by email", () => {
    render(
      <StatusStep
        status="success"
        creatorName="Aline Uwase"
        handle="aline"
        amount={1000}
        currency="RWF"
        reference="PAYPACK-UI-ANON-1"
        method="momo"
        isAnonymous
        waitingLong={false}
        checking={false}
        onCheck={() => undefined}
        onRetry={() => undefined}
        onClose={() => undefined}
      />,
    );

    expect(
      screen.getByText("Your support reached Aline Uwase as Anonymous."),
    ).toBeInTheDocument();
    expect(screen.getByText("Keep this reference for your receipt.")).toBeInTheDocument();
  });
});
