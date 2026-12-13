import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";

const {
  mockFirestoreGet,
  mockFirestoreQuery,
  mockLogActivity,
  mockProcessPaymentEvent,
  mockForwardToDomainWorker,
} = vi.hoisted(() => ({
  mockFirestoreGet: vi.fn(),
  mockFirestoreQuery: vi.fn(),
  mockLogActivity: vi.fn(),
  mockProcessPaymentEvent: vi.fn(),
  mockForwardToDomainWorker: vi.fn(),
}));

vi.mock("../src/firestore", async () => {
  const actual = await vi.importActual<typeof import("../src/firestore")>("../src/firestore");
  return {
    ...actual,
    firestoreGet: (...args: unknown[]) => mockFirestoreGet(...args),
    firestoreQuery: (...args: unknown[]) => mockFirestoreQuery(...args),
    firestoreCreateIfAbsent: vi.fn().mockResolvedValue({ created: true }),
    firestoreCommit: vi.fn().mockResolvedValue({ ok: true, status: 200 }),
    firestorePost: vi.fn().mockResolvedValue({}),
    firestorePatch: vi.fn().mockResolvedValue({}),
  };
});

vi.mock("../src/logger", () => ({
  logActivity: (...args: unknown[]) => mockLogActivity(...args),
}));

vi.mock("../src/services/eventProcessor", () => ({
  processPaymentEvent: (...args: unknown[]) => mockProcessPaymentEvent(...args),
}));

vi.mock("../src/services/dispatch", () => ({
  forwardToDomainWorker: (...args: unknown[]) => mockForwardToDomainWorker(...args),
  getCallbackUrl: (type: string) =>
    type === "support" ? "https://support.example.com/callback" : null,
}));

import paymentsWorker from "../src/index";
import { handlePesapalIPN } from "../src/services/webhooks";

const baseEnv = {
  FIREBASE_API_KEY: "fb-api-key",
  FIREBASE_PROJECT_ID: "agaseke4creators",
  FIREBASE_CLIENT_EMAIL: "svc@agaseke4creators.iam.gserviceaccount.com",
  FIREBASE_PRIVATE_KEY: "private-key",
  PAYPACK_CLIENT_ID: "pp-id",
  PAYPACK_CLIENT_SECRET: "pp-secret",
  PAYPACK_WEBHOOK_SECRET: "pp-wh-secret",
  PESAPAL_URL: "https://pay.pesapal.com/v3",
  PESAPAL_CONSUMER_KEY: "pesapal-ck",
  PESAPAL_CONSUMER_SECRET: "pesapal-cs",
  APP_URL: "https://agaseke.me",
  NEXT_PUBLIC_PLATFORM_SHARE: "0.1",
  NEXT_PUBLIC_CREATOR_SHARE: "0.9",
  NEXT_PUBLIC_PLATFORM_SHARE_WITH_REFERRAL: "0.09",
  NEXT_PUBLIC_REFERRAL_SHARE: "0.01",
  COMMS_WORKER_URL: "https://comms.example.com",
  SUPPORT_WORKER_URL: "https://support.example.com",
  STORE_WORKER_URL: "https://store.example.com",
  BOOKINGS_WORKER_URL: "https://bookings.example.com",
  COMMUNITY_WORKER_URL: "https://community.example.com",
  INTERNAL_AUTH_SECRET: "internal-secret",
  PROCESSOR_FEE_PERCENT: "0",
} as Env;

describe("Pesapal IPN webhook resilience and verification", () => {
  const ctx = {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
  } as unknown as ExecutionContext;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    mockLogActivity.mockResolvedValue(undefined);
    mockProcessPaymentEvent.mockResolvedValue({ applied: true, duplicate: false });
    mockForwardToDomainWorker.mockResolvedValue(true);
    mockFirestoreQuery.mockResolvedValue([]);
    mockFirestoreGet.mockResolvedValue(null);
  });

  it("returns 400 INVALID_PAYLOAD instead of 500 when POST body has invalid JSON", async () => {
    const res = await paymentsWorker.fetch(
      new Request("https://payments.api.agaseke.me/api/payments/webhooks/pesapal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad-json",
      }),
      baseEnv,
      ctx,
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("INVALID_PAYLOAD");
  });

  it("rejects HTTP 200 RequestToken payloads that contain an error object or no token and logs to activityLogs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            token: null,
            error: {
              error_type: "api_error",
              code: "invalid_consumer_key_or_secret",
              message: "Consumer key invalid",
            },
          }),
          { status: 200 },
        ),
      ),
    );

    await expect(
      handlePesapalIPN(baseEnv, {
        OrderTrackingId: "track-1",
        OrderMerchantReference: "AGS-CARD-1",
        OrderNotificationType: "IPNCHANGE",
      }),
    ).rejects.toMatchObject({
      code: "PROVIDER_AUTH_FAILED",
      statusCode: 502,
    });

    expect(mockLogActivity).toHaveBeenCalledWith(
      baseEnv,
      "error",
      "payment",
      "Card IPN: Pesapal auth failed",
      expect.objectContaining({ ref: "AGS-CARD-1" }),
    );
  });

  it("handles empty Pesapal v3 error objects, normalizes camelCase IPN payloads, falls back to direct doc lookup, and logs verification rejections", async () => {
    mockFirestoreGet.mockResolvedValue({
      name: "projects/agaseke4creators/databases/(default)/documents/transactions/AGS-CARD-FALLBACK-1",
      updateTime: "2026-12-12T10:00:00Z",
      fields: {
        amount: { integerValue: "5000" },
        currency: { stringValue: "RWF" },
        type: { stringValue: "support" },
        creatorId: { stringValue: "aline" },
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).endsWith("/api/Auth/RequestToken")) {
          return new Response(
            JSON.stringify({
              token: "valid-pesapal-token",
              error: { error_type: null, code: null, message: null },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            merchant_reference: "AGS-CARD-FALLBACK-1",
            order_tracking_id: "track-fallback-1",
            amount: 5000,
            currency: "RWF",
            payment_status_description: "Completed",
            status_code: 1,
            payment_method: "Visa",
            error: { error_type: null, code: null, message: null },
          }),
          { status: 200 },
        );
      }),
    );

    const res = await paymentsWorker.fetch(
      new Request("https://payments.api.agaseke.me/api/payments/webhooks/pesapal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          orderTrackingId: "track-fallback-1",
          orderMerchantReference: "AGS-CARD-FALLBACK-1",
          orderNotificationType: "ipnchange",
        }),
      }),
      baseEnv,
      ctx,
    );

    expect(res.status).toBe(200);
    expect(mockFirestoreGet).toHaveBeenCalledWith(
      baseEnv,
      "transactions/AGS-CARD-FALLBACK-1",
    );
    expect(mockProcessPaymentEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        docId: "AGS-CARD-FALLBACK-1",
        paymentRef: "AGS-CARD-FALLBACK-1",
        nextState: "successful",
        provider: "pesapal",
      }),
    );
  });

  it("logs verification rejections (such as amount mismatch) to activityLogs", async () => {
    mockFirestoreQuery.mockResolvedValue([
      {
        name: "projects/agaseke4creators/databases/(default)/documents/transactions/tx-mismatch",
        fields: {
          ref: { stringValue: "AGS-CARD-MISMATCH" },
          amount: { integerValue: "10000" },
          currency: { stringValue: "RWF" },
        },
      },
    ]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).endsWith("/api/Auth/RequestToken")) {
          return new Response(JSON.stringify({ token: "valid-token" }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            merchant_reference: "AGS-CARD-MISMATCH",
            order_tracking_id: "track-m",
            amount: 100,
            currency: "RWF",
            payment_status_description: "Completed",
          }),
          { status: 200 },
        );
      }),
    );

    await expect(
      handlePesapalIPN(baseEnv, {
        OrderTrackingId: "track-m",
        OrderMerchantReference: "AGS-CARD-MISMATCH",
        OrderNotificationType: "IPNCHANGE",
      }),
    ).rejects.toMatchObject({ code: "AMOUNT_MISMATCH" });

    expect(mockLogActivity).toHaveBeenCalledWith(
      baseEnv,
      "error",
      "payment",
      expect.stringMatching(/Card IPN rejected/i),
      expect.objectContaining({
        code: "AMOUNT_MISMATCH",
        ref: "AGS-CARD-MISMATCH",
      }),
    );
  });
});
