import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextRequest } from "next/server";
import {
  doesPhoneCodeMatchCountry,
  validatePayoutMethods,
  type CountryOptionRecord,
  type PayoutMethod,
} from "@/lib/payouts/methods";
import { resolveTargetPayoutAccount } from "@/lib/payouts/targetAccount";
import { buildPayoutOverview } from "@/lib/payouts/overview";

const RW: CountryOptionRecord = {
  id: "rw",
  code: "RW",
  name: "Rwanda",
  flag: "🇷🇼",
  phoneCode: "+250",
};

describe("payout method validation (international bank & MoMo country phone code)", () => {
  it("validates mobile money dial code matches selected database country", () => {
    expect(doesPhoneCodeMatchCountry("+250", RW).matched).toBe(true);
    expect(doesPhoneCodeMatchCountry("250", RW).matched).toBe(true);

    const mismatch = doesPhoneCodeMatchCountry("+254", RW);
    expect(mismatch.matched).toBe(false);
    expect(mismatch.reason).toContain("+250");
  });

  it("requires international bank fields and valid SWIFT/BIC, rejecting invalid codes", () => {
    const badMethods: PayoutMethod[] = [
      {
        id: "bank_1",
        type: "bank",
        isPreferred: true,
        bank: {
          accountHolderName: "Aline Uwase",
          bankName: "Bank of Kigali",
          accountNumber: "400123456789",
          swiftBic: "BAD",
          bankCountry: "",
        },
      },
    ];

    const res = validatePayoutMethods(badMethods, RW);
    expect(res.valid).toBe(false);
    expect(res.errorsById.bank_1.swiftBic).toMatch(/8 or 11-character/i);

    const goodMethods: PayoutMethod[] = [
      {
        id: "bank_1",
        type: "bank",
        isPreferred: true,
        bank: {
          accountHolderName: "Aline Uwase",
          bankName: "Bank of Kigali",
          accountNumber: "400123456789",
          swiftBic: "BKIGRWRW",
          routingCode: "040",
          bankCountry: "RW",
          bankCity: "Kigali",
          bankAddress: "KN 4 Ave",
        },
      },
      {
        id: "momo_1",
        type: "mobile_money",
        isPreferred: false,
        mobileMoney: {
          provider: "MTN Mobile Money",
          accountName: "Aline Uwase",
          phoneCode: "+250",
          phoneNumber: "780000000",
          fullPhoneNumber: "+250780000000",
        },
      },
    ];

    expect(validatePayoutMethods(goodMethods, RW).valid).toBe(true);
  });

  it("rejects mobile money payout method when phone code does not match selected country", () => {
    const methods: PayoutMethod[] = [
      {
        id: "momo_bad",
        type: "mobile_money",
        isPreferred: true,
        mobileMoney: {
          provider: "M-Pesa",
          accountName: "Aline Uwase",
          phoneCode: "+254",
          phoneNumber: "712345678",
          fullPhoneNumber: "+254712345678",
        },
      },
    ];

    const res = validatePayoutMethods(methods, RW);
    expect(res.valid).toBe(false);
    expect(res.errorsById.momo_bad.phoneCode).toMatch(/must match rwanda \(\+250\)/i);
  });
});

describe("preferred payout method & currency resolution", () => {
  it("picks the most preferred payout method from multiple options for withdrawals and destination", () => {
    const target = resolveTargetPayoutAccount({
      verified: true,
      verifiedPayoutCurrency: "USD",
      preferredPayoutMethodId: "pm_bank",
      payoutMethods: [
        {
          id: "pm_momo",
          type: "mobile_money",
          isPreferred: false,
          mobileMoney: {
            provider: "MTN Mobile Money",
            accountName: "Aline Uwase",
            phoneCode: "+250",
            phoneNumber: "780000000",
            fullPhoneNumber: "+250780000000",
          },
        },
        {
          id: "pm_bank",
          type: "bank",
          isPreferred: true,
          bank: {
            accountHolderName: "Aline Uwase",
            bankName: "Equity Bank Rwanda",
            accountNumber: "400999888777",
            swiftBic: "EQBLRWRW",
            routingCode: "001122",
            bankCountry: "RW",
          },
        },
      ],
    });

    expect(target.methodId).toBe("pm_bank");
    expect(target.payoutPreference).toBe("bank");
    expect(target.providerLabel).toBe("Equity Bank Rwanda");
    expect(target.accountNumber).toBe("400999888777");
    expect(target.swiftCode).toBe("EQBLRWRW");
    expect(target.routingCode).toBe("001122");
    expect(target.payoutCurrency).toBe("USD");
    expect(target.methodCount).toBe(2);
  });

  it("uses verifiedPayoutCurrency in buildPayoutOverview while falling back cleanly for legacy creators", () => {
    const withPayoutCurrency = buildPayoutOverview(
      {
        currency: "RWF",
        verifiedPayoutCurrency: "USD",
        pendingPayout: 14000,
        pendingPayoutUSD: 25,
      },
      [
        { code: "RWF", payoutThreshold: 10000 },
        { code: "USD", payoutThreshold: 20 },
      ],
    );
    expect(withPayoutCurrency.creatorCurrency).toBe("USD");
    expect(withPayoutCurrency.withdrawThreshold).toBe(20);

    const legacyCreator = buildPayoutOverview(
      {
        currency: "RWF",
        pendingPayout: 14000,
      },
      [{ code: "RWF", payoutThreshold: 10000 }],
    );
    expect(legacyCreator.creatorCurrency).toBe("RWF");
  });
});

describe("POST /api/creators/payout-methods", () => {
  it("rejects unverified creators with 403 and mismatched MoMo phone codes with 400", async () => {
    vi.resetModules();

    let creatorVerified = false;
    const mockDb = {
      batch: () => ({ update: vi.fn(), set: vi.fn(), commit: vi.fn(async () => {}) }),
      collection: (name: string) => ({
        doc: (id?: string) => ({ id: id || "log_1" }),
        where: () => ({
          where: () => ({
            limit: () => ({ get: async () => ({ empty: true, docs: [] }) }),
          }),
          limit: () => ({
            get: async () => {
              if (name === "creators") {
                return {
                  empty: false,
                  docs: [
                    {
                      id: "aline",
                      ref: { path: "creators/aline" },
                      data: () => ({ uid: "uid-aline", verified: creatorVerified }),
                    },
                  ],
                };
              }
              if (name === "countries") {
                return {
                  empty: false,
                  docs: [{ id: "rw", data: () => RW }],
                };
              }
              if (name === "currencies") {
                return {
                  empty: false,
                  docs: [{ id: "usd", data: () => ({ code: "USD", enabled: true }) }],
                };
              }
              return { empty: true, docs: [] };
            },
          }),
        }),
      }),
    };

    vi.doMock("@/db/firebaseAdmin", () => ({
      admin: { firestore: { FieldValue: { serverTimestamp: () => "TS" } } },
      adminDb: mockDb,
    }));
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAuth: vi.fn(async () => ({ uid: "uid-aline", email: "aline@example.com" })),
    }));

    const { POST } = await import("@/app/api/creators/payout-methods/route");

    const unverifiedRes = await POST(
      new NextRequest("http://localhost/api/creators/payout-methods", {
        method: "POST",
        body: JSON.stringify({
          country: "RW",
          payoutCurrency: "USD",
          payoutMethods: [],
        }),
      }),
    );
    expect(unverifiedRes.status).toBe(403);

    creatorVerified = true;
    const mismatchRes = await POST(
      new NextRequest("http://localhost/api/creators/payout-methods", {
        method: "POST",
        body: JSON.stringify({
          country: "RW",
          payoutCurrency: "USD",
          payoutMethods: [
            {
              id: "pm_momo",
              type: "mobile_money",
              isPreferred: true,
              mobileMoney: {
                provider: "M-Pesa",
                accountName: "Aline Uwase",
                phoneCode: "+254",
                phoneNumber: "712345678",
              },
            },
          ],
        }),
      }),
    );
    expect(mismatchRes.status).toBe(400);
    const mismatchJson = (await mismatchRes.json()) as Record<string, unknown>;
    expect(String(mismatchJson.error)).toMatch(/\+250/);

    vi.doUnmock("@/db/firebaseAdmin");
    vi.doUnmock("@/lib/authMiddleware");
  });

  it("updates multi-method payout options & preferred method for already-verified creators while keeping verified=true", async () => {
    vi.resetModules();
    const updates: Array<{ path: string; data: Record<string, unknown> }> = [];
    const sets: Array<{ path: string; data: Record<string, unknown> }> = [];

    const mockBatch = {
      update: vi.fn((ref: { path: string }, data: Record<string, unknown>) => {
        updates.push({ path: ref.path, data });
      }),
      set: vi.fn((ref: { path: string }, data: Record<string, unknown>) => {
        sets.push({ path: ref.path, data });
      }),
      commit: vi.fn(async () => {}),
    };

    const mockDb = {
      batch: () => mockBatch,
      collection: (name: string) => ({
        doc: (id?: string) => ({ path: `${name}/${id || "auto"}`, id: id || "auto" }),
        where: () => ({
          where: () => ({
            limit: () => ({
              get: async () => ({
                empty: false,
                docs: [
                  {
                    id: "req_approved_1",
                    ref: { path: "verificationRequests/req_approved_1" },
                    data: () => ({ status: "approved" }),
                  },
                ],
              }),
            }),
          }),
          limit: () => ({
            get: async () => {
              if (name === "creators") {
                return {
                  empty: false,
                  docs: [
                    {
                      id: "aline",
                      ref: { path: "creators/aline" },
                      data: () => ({ uid: "uid-aline", verified: true }),
                    },
                  ],
                };
              }
              if (name === "countries") {
                return { empty: false, docs: [{ id: "rw", data: () => RW }] };
              }
              if (name === "currencies") {
                return {
                  empty: false,
                  docs: [{ id: "usd", data: () => ({ code: "USD", enabled: true }) }],
                };
              }
              return { empty: true, docs: [] };
            },
          }),
        }),
      }),
    };

    vi.doMock("@/db/firebaseAdmin", () => ({
      admin: { firestore: { FieldValue: { serverTimestamp: () => "TS" } } },
      adminDb: mockDb,
    }));
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAuth: vi.fn(async () => ({ uid: "uid-aline", email: "aline@example.com" })),
    }));

    const { POST } = await import("@/app/api/creators/payout-methods/route");
    const res = await POST(
      new NextRequest("http://localhost/api/creators/payout-methods", {
        method: "POST",
        body: JSON.stringify({
          country: "RW",
          payoutCurrency: "USD",
          preferredPayoutMethodId: "pm_bank",
          payoutMethods: [
            {
              id: "pm_momo",
              type: "mobile_money",
              isPreferred: false,
              mobileMoney: {
                provider: "MTN Mobile Money",
                accountName: "Aline Uwase",
                phoneCode: "+250",
                phoneNumber: "780000000",
              },
            },
            {
              id: "pm_bank",
              type: "bank",
              isPreferred: true,
              bank: {
                accountHolderName: "Aline Uwase",
                bankName: "Bank of Kigali",
                accountNumber: "400123456789",
                swiftBic: "BKIGRWRW",
                routingCode: "040",
                bankCountry: "RW",
              },
            },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    const creatorUpdate = updates.find((u) => u.path === "creators/aline");
    expect(creatorUpdate?.data.verified).toBe(true);
    expect(creatorUpdate?.data.payoutCurrency).toBe("USD");
    expect(creatorUpdate?.data.preferredPayoutMethodId).toBe("pm_bank");
    expect(creatorUpdate?.data.verifiedAccountNumber).toBe("400123456789");
    expect(creatorUpdate?.data.verifiedSwiftCode).toBe("BKIGRWRW");
    expect(creatorUpdate?.data.verifiedRoutingCode).toBe("040");
    expect(
      updates.some((u) => u.path === "verificationRequests/req_approved_1"),
    ).toBe(true);
    expect(sets.length).toBeGreaterThanOrEqual(1);

    vi.doUnmock("@/db/firebaseAdmin");
    vi.doUnmock("@/lib/authMiddleware");
  });
});

describe("PayoutsPage Destination card", () => {
  it("displays the creator's most preferred payout choice and currency", async () => {
    vi.resetModules();

    const mockCreator = {
      uid: "uid-aline",
      handle: "aline",
      name: "Aline Uwase",
      verified: true,
      currency: "RWF",
      verifiedPayoutCurrency: "USD",
      preferredPayoutMethodId: "pm_bank",
      payoutMethods: [
        {
          id: "pm_momo",
          type: "mobile_money",
          isPreferred: false,
          mobileMoney: {
            provider: "MTN Mobile Money",
            accountName: "Aline Uwase",
            phoneCode: "+250",
            phoneNumber: "780000000",
            fullPhoneNumber: "+250780000000",
          },
        },
        {
          id: "pm_bank",
          type: "bank",
          isPreferred: true,
          bank: {
            accountHolderName: "Aline Uwase",
            bankName: "Equity Bank Rwanda",
            accountNumber: "400999888777",
            swiftBic: "EQBLRWRW",
            bankCountry: "RW",
          },
        },
      ],
    };
    const mockRouter = { push: vi.fn() };
    const mockOverview = {
      creatorCurrency: "USD",
      withdrawThreshold: 20,
      perCurrencyBalances: [
        { currency: "USD", pending: 50, threshold: 20, earnings: 100 },
      ],
      earningsBreakdown: null,
    };
    vi.doMock("next/navigation", () => ({
      useRouter: () => mockRouter,
    }));
    vi.doMock("@/auth/AuthContext", () => ({
      useAuth: () => ({
        creator: mockCreator,
      }),
    }));
    vi.doMock("@/lib/payoutsService", () => ({
      fetchPayoutOverview: vi.fn(async () => mockOverview),
      requestWithdrawalQuote: vi.fn(),
      submitWithdrawRequest: vi.fn(),
      subscribeToCreatorPayouts: (_uid: string, cb: (items: unknown[]) => void) => {
        cb([]);
        return () => {};
      },
      subscribeToCreatorWithdrawRequests: (_uid: string, cb: (items: unknown[]) => void) => {
        cb([]);
        return () => {};
      },
      subscribeToLatestVerificationRequest: () => () => {},
    }));

    const { default: PayoutsPage } = await import(
      "@/components/pages/Dashboards/PayoutsPage"
    );

    render(<PayoutsPage />);

    expect(await screen.findByText("Equity Bank Rwanda")).toBeInTheDocument();
    expect(screen.getByText(/most preferred/i)).toBeInTheDocument();
    expect(screen.getByText(/receives in usd/i)).toBeInTheDocument();
    expect(screen.getByText(/swift eqblrwrw/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^update$/i })).toBeInTheDocument();

    vi.doUnmock("next/navigation");
    vi.doUnmock("@/auth/AuthContext");
    vi.doUnmock("@/lib/payoutsService");
  });
});
