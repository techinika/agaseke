import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecutionContext } from "@cloudflare/workers-types";
import type { Env, InitRequest } from "../src/types";

const mockFirestoreGet = vi.fn();
const mockFirestorePost = vi.fn();
const mockFirestoreSet = vi.fn();
const mockFirestoreQuery = vi.fn();
const mockFirestoreQueryAll = vi.fn();
const mockResolvePayment = vi.fn();
const mockReserveAttempt = vi.fn();
const mockCompleteAttempt = vi.fn();
const mockFailAttempt = vi.fn();

vi.mock("../src/firestore", () => ({
  convertFromFields: (fields: Record<string, unknown>) => fields,
  convertToFields: (obj: Record<string, unknown>) => obj,
  firestoreGet: (...args: unknown[]) => mockFirestoreGet(...args),
  firestorePost: (...args: unknown[]) => mockFirestorePost(...args),
  firestoreSet: (...args: unknown[]) => mockFirestoreSet(...args),
  firestoreQuery: (...args: unknown[]) => mockFirestoreQuery(...args),
  firestoreQueryAll: (...args: unknown[]) => mockFirestoreQueryAll(...args),
}));

vi.mock("../src/logger", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/adminNotifications", () => ({
  notifyAdmins: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/services/repository", () => ({
  createPaymentRepository: () => ({
    get: vi.fn().mockResolvedValue(null),
    query: vi.fn().mockResolvedValue([]),
  }),
}));

vi.mock("../src/services/quotes", () => ({
  loadCheckoutQuote: vi.fn().mockResolvedValue(null),
  consumeCheckoutQuote: vi.fn().mockResolvedValue(undefined),
  createCheckoutQuote: vi.fn(),
}));

vi.mock("../src/services/pricing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/services/pricing")>();
  return {
    ...actual,
    resolvePayment: (...args: unknown[]) => mockResolvePayment(...args),
  };
});

vi.mock("../src/services/idempotency", () => ({
  normalizeIdempotencyKey: (raw: unknown) =>
    typeof raw === "string" && raw.trim() ? raw.trim() : null,
  hashRequest: vi.fn().mockResolvedValue("req-hash-1"),
  reserveAttempt: (...args: unknown[]) => mockReserveAttempt(...args),
  completeAttempt: (...args: unknown[]) => mockCompleteAttempt(...args),
  failAttempt: (...args: unknown[]) => mockFailAttempt(...args),
}));

import worker from "../src/index";
import { optionalAuth } from "../src/auth";
import { initiateMomoPayment } from "../src/services/momo";
import { initiateCardPayment } from "../src/services/card";
import { cancelTransaction } from "../src/services/retry";
import { getPublicTransactionStatus } from "../src/services/transactions";
import { hashGuestToken } from "../src/services/guestToken";

const env = {
  FIREBASE_API_KEY: "test-api-key",
  FIREBASE_PROJECT_ID: "test-project",
  FIREBASE_CLIENT_EMAIL: "test@example.com",
  FIREBASE_PRIVATE_KEY: "test-key",
  PAYPACK_CLIENT_ID: "pp-id",
  PAYPACK_CLIENT_SECRET: "pp-secret",
  PAYPACK_WEBHOOK_SECRET: "pp-wh",
  PESAPAL_URL: "https://pesapal.example.com",
  PESAPAL_CONSUMER_KEY: "pk",
  PESAPAL_CONSUMER_SECRET: "ps",
  PESAPAL_IPN_ID: "ipn-fallback",
  APP_URL: "https://agaseke.me",
  NEXT_PUBLIC_PLATFORM_SHARE: "0.10",
  NEXT_PUBLIC_CREATOR_SHARE: "0.90",
  NEXT_PUBLIC_PLATFORM_SHARE_WITH_REFERRAL: "0.09",
  NEXT_PUBLIC_REFERRAL_SHARE: "0.01",
  PAYMENTS_WORKER_URL: "https://payments.api.agaseke.me",
  COMMS_WORKER_URL: "https://comms.example.com",
  SUPPORT_WORKER_URL: "https://support.example.com",
  STORE_WORKER_URL: "https://store.example.com",
  BOOKINGS_WORKER_URL: "https://bookings.example.com",
  COMMUNITY_WORKER_URL: "https://community.example.com",
  INTERNAL_AUTH_SECRET: "internal-secret",
  PROCESSOR_FEE_PERCENT: "2",
} as Env;

const ctx = {
  waitUntil: vi.fn(),
  passThroughOnException: vi.fn(),
} as unknown as ExecutionContext;

describe("anonymous support payments worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    mockReserveAttempt.mockResolvedValue({ created: true });
    mockCompleteAttempt.mockResolvedValue(undefined);
    mockFailAttempt.mockResolvedValue(undefined);
    mockFirestorePost.mockResolvedValue({ name: "transactions/PAYPACK-ANON-1" });
    mockFirestoreSet.mockResolvedValue({ name: "transactions/AGS-CARD-ANON" });
    mockFirestoreQuery.mockResolvedValue([]);
    mockFirestoreGet.mockResolvedValue(null);
    mockResolvePayment.mockResolvedValue({
      type: "support",
      creatorHandle: "aline",
      creatorUid: "creator-uid-1",
      currency: "RWF",
      totalAmount: 1000,
      platformFee: 100,
      creatorEarnings: 900,
      referralEarnings: 0,
      processorCost: 0,
      includeReferral: false,
      referralUid: "",
      referralId: "",
    });
  });

  it("optionalAuth returns null when Authorization is absent and 401 when non-empty header is invalid", async () => {
    const noHeader = await optionalAuth(
      new Request("https://payments.api.agaseke.me/api/payments/momo/initiate", {
        method: "POST",
      }),
      env.FIREBASE_API_KEY,
      env.FIREBASE_PROJECT_ID,
    );
    expect(noHeader).toBeNull();

    const malformed = await optionalAuth(
      new Request("https://payments.api.agaseke.me/api/payments/momo/initiate", {
        method: "POST",
        headers: { Authorization: "Basic not-bearer" },
      }),
      env.FIREBASE_API_KEY,
      env.FIREBASE_PROJECT_ID,
    );
    expect(malformed).toBeInstanceOf(Response);
    expect((malformed as Response).status).toBe(401);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "INVALID_ID_TOKEN" } }), { status: 400 }),
    );
    const invalidBearer = await optionalAuth(
      new Request("https://payments.api.agaseke.me/api/payments/momo/initiate", {
        method: "POST",
        headers: { Authorization: "Bearer invalid.jwt.token" },
      }),
      env.FIREBASE_API_KEY,
      env.FIREBASE_PROJECT_ID,
    );
    expect(invalidBearer).toBeInstanceOf(Response);
    expect((invalidBearer as Response).status).toBe(401);
  });

  it("initiates anonymous guest MoMo support without storing buyer PII and returns a guestToken", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: "pp-token" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ref: "PAYPACK-ANON-1" }), { status: 200 }));

    const result = await initiateMomoPayment(
      env,
      {
        type: "support",
        creatorHandle: "aline",
        amount: 1000,
        currency: "RWF",
        phone: "0781234567",
        email: "attacker-supplied@example.com",
        buyerName: "Hidden Name",
        message: "Keep creating!",
      } as unknown as InitRequest,
      "anonymous",
      "idem-anon-momo-1",
      { userEmail: "ignored@example.com" },
    );

    expect(result.ref).toBe("PAYPACK-ANON-1");
    expect(result.status).toBe("pending");
    expect(result.guestToken).toBeTruthy();

    const savedFields = mockFirestorePost.mock.calls[0]?.[2]?.fields as Record<string, unknown>;
    expect(savedFields.supporterId).toBe("anonymous");
    expect(savedFields.buyerId).toBe("anonymous");
    expect(savedFields.initiatedBy).toBe("anonymous");
    expect(savedFields.anonymous).toBe(true);
    expect(savedFields.guestTokenHash).toBe(await hashGuestToken(result.guestToken!));
    expect(savedFields.buyerEmail).toBeUndefined();
    expect(savedFields.buyerName).toBeUndefined();
    expect(savedFields.supporterName).toBeUndefined();
    expect(savedFields.retryPayload).toMatchObject({
      creatorHandle: "aline",
      type: "support",
      currency: "RWF",
      amount: 1000,
      anonymous: true,
    });
    expect((savedFields.retryPayload as Record<string, unknown>).email).toBeUndefined();
    expect((savedFields.retryPayload as Record<string, unknown>).buyerEmail).toBeUndefined();
    expect((savedFields.retryPayload as Record<string, unknown>).buyerName).toBeUndefined();
  });

  it("forces anonymous identity and strips PII when a signed-in user enables anonymous mode on card gift support", async () => {
    mockResolvePayment.mockResolvedValueOnce({
      type: "gift",
      creatorHandle: "aline",
      creatorUid: "creator-uid-1",
      currency: "USD",
      totalAmount: 10,
      platformFee: 1,
      creatorEarnings: 9,
      referralEarnings: 0,
      processorCost: 0.2,
      includeReferral: false,
      referralUid: "",
      referralId: "",
    });

    const pesapalBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const target = String(url);
      if (init?.body) {
        pesapalBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      if (target.endsWith("/api/Auth/RequestToken")) {
        return new Response(JSON.stringify({ token: "pesapal-jwt" }), { status: 200 });
      }
      if (target.endsWith("/api/URLSetup/RegisterIPN")) {
        return new Response(JSON.stringify({ ipn_id: "ipn-1" }), { status: 200 });
      }
      if (target.endsWith("/api/Transactions/SubmitOrderRequest")) {
        return new Response(
          JSON.stringify({
            redirect_url: "https://pesapal.example.com/checkout/anon-1",
            order_tracking_id: "trk-anon-1",
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const result = await initiateCardPayment(
      env,
      {
        type: "gift",
        creatorHandle: "aline",
        amount: 10,
        currency: "USD",
        anonymous: true,
        buyerEmail: "signedin@example.com",
        buyerName: "Signed In User",
      } as unknown as InitRequest,
      "signed-in-uid-42",
      "idem-anon-card-1",
      { userEmail: "signedin@example.com" },
    );

    expect(result.status).toBe("pending");
    expect(result.redirect_url).toBe("https://pesapal.example.com/checkout/anon-1");
    expect(result.guestToken).toBeTruthy();

    const submitOrder = pesapalBodies[2];
    expect(submitOrder.billing_address).toEqual({
      email_address: "anonymous@agaseke.me",
      first_name: "Anonymous",
      last_name: "Supporter",
      country_code: "RW",
    });

    const savedTx = mockFirestoreSet.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(savedTx.supporterId).toBe("anonymous");
    expect(savedTx.buyerId).toBe("anonymous");
    expect(savedTx.anonymous).toBe(true);
    expect(savedTx.guestTokenHash).toBe(await hashGuestToken(result.guestToken!));
    expect(savedTx.buyerEmail).toBeUndefined();
    expect(savedTx.buyerName).toBeUndefined();
    expect(savedTx.supporterName).toBeUndefined();
    expect((savedTx.retryPayload as Record<string, unknown>).buyerEmail).toBeUndefined();
  });

  it("allows anonymous cancellation only with a matching guestToken and rejects missing/wrong tokens", async () => {
    const token = "guest-secret-token-123";
    const tokenHash = await hashGuestToken(token);

    mockFirestoreQuery.mockResolvedValue([
      {
        name: "projects/test/databases/(default)/documents/transactions/TX-ANON-PENDING",
        fields: {
          ref: "TX-ANON-PENDING",
          supporterId: "anonymous",
          anonymous: true,
          guestTokenHash: tokenHash,
          status: "pending",
        },
      },
    ]);

    await expect(
      cancelTransaction(env, "anonymous", "TX-ANON-PENDING", null, ""),
    ).rejects.toThrow("You can only cancel your own transactions");

    await expect(
      cancelTransaction(env, "anonymous", "TX-ANON-PENDING", null, "wrong-token"),
    ).rejects.toThrow("You can only cancel your own transactions");

    expect(mockFirestoreSet).not.toHaveBeenCalled();

    const cancelled = await cancelTransaction(
      env,
      "anonymous",
      "TX-ANON-PENDING",
      null,
      token,
    );
    expect(cancelled).toEqual({ ref: "TX-ANON-PENDING", status: "cancelled" });
    expect(mockFirestoreSet).toHaveBeenCalledTimes(1);
  });

  it("getPublicTransactionStatus returns only non-PII fields", async () => {
    mockFirestoreQuery.mockResolvedValueOnce([
      {
        name: "projects/test/databases/(default)/documents/transactions/TX-STATUS-1",
        fields: {
          ref: "TX-STATUS-1",
          status: "successful",
          amount: 2500,
          currency: "RWF",
          type: "support",
          anonymous: true,
          creatorId: "aline",
          phone: "0781234567",
          buyerEmail: "secret@example.com",
          guestTokenHash: "deadbeef",
          supporterId: "anonymous",
          retryPayload: { phone: "0781234567" },
        },
      },
    ]);

    const status = await getPublicTransactionStatus(env, "TX-STATUS-1");
    expect(status).toEqual({
      ref: "TX-STATUS-1",
      status: "successful",
      amount: 2500,
      currency: "RWF",
      type: "support",
      anonymous: true,
      creatorId: "aline",
    });
    expect(status).not.toHaveProperty("phone");
    expect(status).not.toHaveProperty("buyerEmail");
    expect(status).not.toHaveProperty("guestTokenHash");
    expect(status).not.toHaveProperty("retryPayload");
    expect(status).not.toHaveProperty("supporterId");
  });

  it("blocks unauthenticated non-support payments and missing guestToken cancellations at the router", async () => {
    const nonSupportPayloads = [
      { type: "store", productId: "prod-1", creatorHandle: "aline" },
      { productId: "prod-1", creatorHandle: "aline" },
      { type: "booking", bookingId: "bk-1", creatorHandle: "aline" },
      { type: "gathering", gatheringId: "gath-1", creatorHandle: "aline" },
      { type: "community", communityTierId: "tier-1", creatorHandle: "aline" },
    ];
    for (let i = 0; i < nonSupportPayloads.length; i += 1) {
      const res = await worker.fetch(
        new Request("https://payments.api.agaseke.me/api/payments/momo/initiate", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "CF-Connecting-IP": `198.51.100.${10 + i}`,
          },
          body: JSON.stringify(nonSupportPayloads[i]),
        }),
        env,
        ctx,
      );
      expect(res.status).toBe(401);
    }

    const cancelNoToken = await worker.fetch(
      new Request("https://payments.api.agaseke.me/api/payments/transactions/cancel", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "CF-Connecting-IP": "198.51.100.55",
        },
        body: JSON.stringify({ ref: "TX-ANON-PENDING" }),
      }),
      env,
      ctx,
    );
    expect(cancelNoToken.status).toBe(401);

    const invalidRefStatus = await worker.fetch(
      new Request("https://payments.api.agaseke.me/api/payments/transactions/status?ref=bad", {
        method: "GET",
        headers: { "CF-Connecting-IP": "198.51.100.56" },
      }),
      env,
      ctx,
    );
    expect(invalidRefStatus.status).toBe(400);
  });
});
