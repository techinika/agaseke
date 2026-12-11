import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextRequest } from "next/server";
import type { PaymentsDiagnosticsReport } from "@/lib/admin/paymentsDiagnostics";

async function loadWorkerModule<T>(relPath: string): Promise<T> {
  return (await import(/* @vite-ignore */ relPath)) as T;
}

describe("payments worker webhook & diagnostics", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("inspects Paypack/Pesapal/Firebase config without leaking secrets and passes HMAC self-test", async () => {
    const { inspectPaymentsConfig, testPaypackWebhookHmac } = await loadWorkerModule<{
      inspectPaymentsConfig: (env: Record<string, unknown>) => {
        summary: { ok: boolean; missingRequired: number; invalidCount: number };
        checks: Array<{ key: string; status: string }>;
      };
      testPaypackWebhookHmac: (env: Record<string, unknown>) => Promise<{
        ok: boolean;
        signatureVerified: boolean;
        eventVerified: boolean;
      }>;
    }>("../../workers/payments/src/diagnostics");

    const report = inspectPaymentsConfig({
      PAYPACK_CLIENT_ID: "paypack-client-id-secret",
      PAYPACK_CLIENT_SECRET: "",
      PAYPACK_WEBHOOK_SECRET: "whsec-super-secret-value",
      PESAPAL_URL: "https://pay.pesapal.com/v3",
      PESAPAL_CONSUMER_KEY: "pesapal-consumer-key-val",
      PESAPAL_CONSUMER_SECRET: "pesapal-consumer-secret-val",
      FIREBASE_PROJECT_ID: "agaseke4creators",
      FIREBASE_API_KEY: "AIzaSySecretFirebaseKey1234567890",
      FIREBASE_CLIENT_EMAIL: "svc@agaseke4creators.iam.gserviceaccount.com",
      FIREBASE_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----",
      INTERNAL_AUTH_SECRET: "very-long-internal-secret-value",
      APP_URL: "https://agaseke.me",
      PAYMENTS_WORKER_URL: "https://payments.api.agaseke.me",
      SUPPORT_WORKER_URL: "https://support.api.agaseke.me",
      STORE_WORKER_URL: "https://store.api.agaseke.me",
      BOOKINGS_WORKER_URL: "https://bookings.api.agaseke.me",
      COMMUNITY_WORKER_URL: "https://community.api.agaseke.me",
    });

    expect(report.summary.ok).toBe(false);
    expect(report.summary.missingRequired).toBe(1);
    const byKey = Object.fromEntries(report.checks.map((c) => [c.key, c]));
    expect(byKey.PAYPACK_CLIENT_SECRET.status).toBe("missing");
    expect(JSON.stringify(report)).not.toContain("whsec-super-secret-value");
    expect(JSON.stringify(report)).not.toContain("very-long-internal-secret-value");

    const selfTest = await testPaypackWebhookHmac({
      PAYPACK_WEBHOOK_SECRET: "whsec-super-secret-value",
      PAYMENTS_WORKER_URL: "https://payments.api.agaseke.me",
    });
    expect(selfTest.ok).toBe(true);
    expect(selfTest.signatureVerified).toBe(true);
    expect(selfTest.eventVerified).toBe(true);
  });

  it("responds HTTP 200 to HEAD probes on /api/payments/webhooks/paypack", async () => {
    const workerModule = await loadWorkerModule<{
      default: {
        fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response>;
      };
    }>("../../workers/payments/src/index");

    const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() };
    const res = await workerModule.default.fetch(
      new Request("https://payments.api.agaseke.me/api/payments/webhooks/paypack", {
        method: "HEAD",
      }),
      {},
      ctx,
    );
    expect(res.status).toBe(200);
  });

  it("processes real Paypack webhook payload without currency field for RWF transaction", async () => {
    const { verifyPaypackEvent } = await loadWorkerModule<{
      verifyPaypackEvent: (
        event: { ref: string; status: string; amount: number; currency?: string },
        stored: Record<string, unknown>,
      ) => { state: string; amount: number; currency: string };
    }>("../../workers/payments/src/services/webhookVerify");

    const result = verifyPaypackEvent(
      { ref: "pp-airtel-123", status: "successful", amount: 5000 },
      { ref: "pp-airtel-123", amount: 5000, currency: "RWF", status: "pending" },
    );

    expect(result).toEqual({ state: "successful", amount: 5000, currency: "RWF" });
  });
});

describe("Next.js admin manual confirmation & payments diagnostics routes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("rejects manual confirmation when verifiedReceived checkbox is false", async () => {
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () => ({
        uid: "admin-1",
        email: "admin@agaseke.me",
        isAdmin: true,
      })),
    }));
    vi.doMock("@/db/firebaseAdmin", () => ({
      adminDb: { collection: vi.fn() },
    }));

    const { POST } = await import("@/app/api/admin/transactions/confirm/route");
    const res = await POST(
      new NextRequest("https://agaseke.me/api/admin/transactions/confirm", {
        method: "POST",
        headers: { Authorization: "Bearer admin-tok", "Content-Type": "application/json" },
        body: JSON.stringify({ ref: "tx-1", verifiedReceived: false }),
      }),
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/verify/i);
  });

  it("rejects manual confirmation for failed or cancelled transactions", async () => {
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () => ({
        uid: "admin-1",
        email: "admin@agaseke.me",
        isAdmin: true,
      })),
    }));
    vi.doMock("@/db/firebaseAdmin", () => ({
      adminDb: {
        collection: () => ({
          where: () => ({
            limit: () => ({
              get: async () => ({
                empty: false,
                docs: [
                  {
                    id: "tx-failed-1",
                    exists: true,
                    data: () => ({ ref: "tx-failed-1", status: "failed", amount: 2000 }),
                  },
                ],
              }),
            }),
          }),
        }),
      },
    }));

    const { POST } = await import("@/app/api/admin/transactions/confirm/route");
    const res = await POST(
      new NextRequest("https://agaseke.me/api/admin/transactions/confirm", {
        method: "POST",
        headers: { Authorization: "Bearer admin-tok", "Content-Type": "application/json" },
        body: JSON.stringify({ ref: "tx-failed-1", verifiedReceived: true }),
      }),
    );

    expect(res.status).toBe(409);
  });

  it("falls back to atomic server confirmation + support credit + comms emails when worker returns 404", async () => {
    process.env.INTERNAL_AUTH_SECRET = "internal-test-secret-1234";
    const setWrites: Array<{ path: string; data: unknown }> = [];
    const emailPurposes: string[] = [];

    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () => ({
        uid: "admin-1",
        email: "admin@agaseke.me",
        isAdmin: true,
      })),
    }));

    const makeDocRef = (col: string, id: string) => ({
      path: `${col}/${id}`,
      id,
      get: async () => {
        if (col === "transactions") {
          return {
            exists: true,
            id,
            data: () => ({
              ref: "pp-stalled-1",
              status: "stalled",
              type: "support",
              paymentMethod: "momo",
              amount: 3000,
              currency: "RWF",
              creatorId: "aline",
              creatorUid: "creator-uid-1",
              supporterId: "supporter-uid-1",
              buyerEmail: "supporter@example.com",
              supporterName: "Jean",
              message: "Keep creating!",
            }),
          };
        }
        if (col === "creators") {
          return {
            exists: true,
            id,
            data: () => ({
              name: "Aline",
              email: "aline@example.com",
              supportThankYouEnabled: true,
            }),
          };
        }
        if (col === "profiles") {
          return {
            exists: true,
            id,
            data: () => ({ email: "aline@example.com", displayName: "Aline" }),
          };
        }
        return { exists: false, id, data: () => undefined };
      },
      set: async (data: unknown) => {
        setWrites.push({ path: `${col}/${id}`, data });
      },
    });

    vi.doMock("@/db/firebaseAdmin", () => ({
      adminDb: {
        collection: (col: string) => ({
          doc: (id: string) => makeDocRef(col, id),
          where: () => ({
            limit: () => ({
              get: async () => ({
                empty: false,
                docs: [
                  {
                    id: "tx-doc-1",
                    exists: true,
                    data: () => ({
                      ref: "pp-stalled-1",
                      status: "stalled",
                      type: "support",
                      paymentMethod: "momo",
                      amount: 3000,
                      currency: "RWF",
                      creatorId: "aline",
                      creatorUid: "creator-uid-1",
                      supporterId: "supporter-uid-1",
                      buyerEmail: "supporter@example.com",
                      supporterName: "Jean",
                      message: "Keep creating!",
                    }),
                  },
                ],
              }),
            }),
          }),
          add: async (data: unknown) => {
            setWrites.push({ path: `${col}/auto`, data });
            return { id: "auto-1" };
          },
        }),
        runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
          const tx = {
            get: async (refObj: { get: () => Promise<unknown> }) => refObj.get(),
            create: (refObj: { path: string }, data: unknown) => {
              setWrites.push({ path: refObj.path, data });
            },
            set: (refObj: { path: string }, data: unknown) => {
              setWrites.push({ path: refObj.path, data });
            },
            update: (refObj: { path: string }, data: unknown) => {
              setWrites.push({ path: refObj.path, data });
            },
          };
          return fn(tx);
        },
      },
    }));

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/payments/admin/confirm")) {
          return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
        }
        if (url.includes("/api/support/callback")) {
          return new Response(JSON.stringify({ error: "Not reachable" }), { status: 503 });
        }
        if (url.includes("/api/emails/send")) {
          const parsed = JSON.parse(String(init?.body || "{}")) as { purpose?: string };
          if (parsed.purpose) emailPurposes.push(parsed.purpose);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return new Response("{}", { status: 404 });
      }),
    );

    const { POST } = await import("@/app/api/admin/transactions/confirm/route");
    const res = await POST(
      new NextRequest("https://agaseke.me/api/admin/transactions/confirm", {
        method: "POST",
        headers: { Authorization: "Bearer admin-tok", "Content-Type": "application/json" },
        body: JSON.stringify({
          docId: "tx-doc-1",
          ref: "pp-stalled-1",
          verifiedReceived: true,
          note: "Verified on Paypack dashboard",
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      credited: boolean;
      dispatched: boolean;
    };
    expect(body.ok).toBe(true);
    expect(body.credited).toBe(true);
    expect(body.dispatched).toBe(true);

    const writtenPaths = setWrites.map((w) => w.path);
    expect(writtenPaths).toContain("transactions/tx-doc-1");
    expect(writtenPaths).toContain("paymentCredits/pp-stalled-1");
    expect(writtenPaths).toContain("platformIncome/pp-stalled-1_platform");
    expect(writtenPaths).toContain("creatorIncome/pp-stalled-1_creator");
    expect(writtenPaths).toContain("supportedCreators/pp-stalled-1_support");
    expect(emailPurposes).toContain("support_received");
    expect(emailPurposes).toContain("support_thank_you");
  });

  it("loads payments diagnostics report with recent Firestore payment errors", async () => {
    process.env.INTERNAL_AUTH_SECRET = "very-long-internal-secret-value";
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () => ({
        uid: "admin-1",
        email: "admin@agaseke.me",
        isAdmin: true,
      })),
    }));
    vi.doMock("@/db/firebaseAdmin", () => ({
      adminDb: {
        collection: (name: string) => ({
          orderBy: () => ({
            limit: () => ({
              get: async () => {
                if (name === "activityLogs") {
                  return {
                    docs: [
                      {
                        id: "log-pay-1",
                        data: () => ({
                          category: "payment",
                          level: "error",
                          ref: "pp-ref-1",
                          message: "Momo webhook rejected: Currency mismatch",
                          error: "CURRENCY_MISMATCH",
                          createdAt: new Date("2026-12-10T10:00:00.000Z"),
                        }),
                      },
                    ],
                  };
                }
                return { docs: [] };
              },
            }),
          }),
        }),
      },
    }));

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            status: "ok",
            service: "agaseke-payments",
            webhookUrls: {
              paypack: "https://payments.api.agaseke.me/api/payments/webhooks/paypack",
              pesapal: "https://payments.api.agaseke.me/api/payments/webhooks/pesapal",
            },
            environment: {
              summary: { ok: true, total: 1, okCount: 1, missingRequired: 0, invalidCount: 0, warningCount: 0 },
              checks: [],
            },
            firestore: { ok: true, latencyMs: 25, httpStatus: 200 },
            paypack: { ok: true, status: "ok", httpStatus: 200, latencyMs: 42, stage: null, error: null, hint: null },
            pesapal: { ok: true, status: "ok", httpStatus: 200, latencyMs: 65, stage: null, error: null, hint: null },
            webhookSelfTest: {
              ok: true,
              secretConfigured: true,
              paypackWebhookUrl: "https://payments.api.agaseke.me/api/payments/webhooks/paypack",
              pesapalWebhookUrl: "https://payments.api.agaseke.me/api/payments/webhooks/pesapal",
              signatureVerified: true,
              eventVerified: true,
              error: null,
              hint: null,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    const { GET } = await import("@/app/api/admin/payments/diagnostics/route");
    const res = await GET(
      new NextRequest("https://agaseke.me/api/admin/payments/diagnostics", {
        headers: { Authorization: "Bearer admin-tok" },
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as PaymentsDiagnosticsReport;
    expect(body.worker.status).toBe("ok");
    expect(body.recentErrors).toHaveLength(1);
    expect(body.recentErrors[0].ref).toBe("pp-ref-1");
  });
});

describe("Admin UI components for manual confirmation and payments diagnostics", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("shows provider verification notice and requires checkbox before manual confirmation in AdminTransactionsPage", async () => {
    vi.doMock("@/db/firebase", () => ({
      auth: {
        currentUser: {
          email: "admin@agaseke.me",
          uid: "admin-1",
          getIdToken: vi.fn(async () => "admin-tok"),
        },
      },
    }));

    const txRow = {
      id: "doc-stalled-1",
      ref: "pp-stalled-airtel-1",
      providerRef: "pp-stalled-airtel-1",
      orderTrackingId: "",
      type: "support",
      status: "stalled",
      paymentMethod: "momo",
      amount: 5000,
      currency: "RWF",
      sourceCurrency: "",
      sourceAmountMinor: 0,
      fxRate: 0,
      creatorId: "aline",
      creatorUid: "uid-aline",
      creatorName: "Aline",
      supporterId: "uid-sup",
      initiatedBy: "uid-sup",
      payerName: "Supporter One",
      payerEmail: "supporter@example.com",
      phone: "0730000000",
      productId: "",
      productName: "",
      message: "Thank you!",
      createdAt: "2026-12-10T10:00:00.000Z",
      successfulAt: "",
      stalledAt: "2026-12-10T10:15:00.000Z",
      cancelledAt: "",
      failedAt: "",
      retriedRef: "",
      retryOfRef: "",
      redirectUrl: "",
    };

    const confirmCalls: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/admin/transactions?")) {
          return new Response(
            JSON.stringify({
              transactions: [txRow],
              total: 1,
              page: 1,
              pageSize: 25,
              totalPages: 1,
              counts: { all: 1, successful: 0, pending: 0, stalled: 1, failed: 0, cancelled: 0 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === "/api/admin/transactions/confirm") {
          confirmCalls.push(JSON.parse(String(init?.body || "{}")));
          return new Response(
            JSON.stringify({ ok: true, credited: true, dispatched: true }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    );

    const { default: AdminTransactionsPage } = await import(
      "@/components/pages/Dashboards/Admin/AdminTransactionsPage"
    );
    render(<AdminTransactionsPage />);

    const confirmButtons = await screen.findAllByRole("button", { name: /^Confirm$/i });
    fireEvent.click(confirmButtons[0]);

    expect(
      await screen.findByText(/Verify funds were received before confirming/i),
    ).toBeInTheDocument();

    const submitBtn = screen.getByRole("button", { name: /Confirm & Credit Creator/i });
    expect(submitBtn).toBeDisabled();

    const checkbox = screen.getByRole("checkbox");
    fireEvent.click(checkbox);
    expect(submitBtn).not.toBeDisabled();

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(confirmCalls).toHaveLength(1);
    });
    expect(confirmCalls[0]).toMatchObject({
      docId: "doc-stalled-1",
      ref: "pp-stalled-airtel-1",
      verifiedReceived: true,
    });
  });

  it("renders AdminPaymentsConfigTab diagnostics and executes live provider & webhook self-test", async () => {
    const report: PaymentsDiagnosticsReport = {
      checkedAt: "2026-12-11T00:00:00.000Z",
      worker: {
        workerUrl: "https://payments.api.agaseke.me",
        workerReachable: true,
        diagnosticsDeployed: true,
        status: "degraded",
        httpStatus: 503,
        stage: "paypack",
        wafBlocked: false,
        latencyMs: 55,
        error: "Paypack auth failed (401): Invalid client_secret",
        hint: "Verify PAYPACK_CLIENT_ID and PAYPACK_CLIENT_SECRET match your Paypack agent credentials.",
        checkedAt: "2026-12-11T00:00:00.000Z",
        webhookUrls: {
          paypack: "https://payments.api.agaseke.me/api/payments/webhooks/paypack",
          pesapal: "https://payments.api.agaseke.me/api/payments/webhooks/pesapal",
        },
        environment: {
          summary: { ok: false, total: 1, okCount: 0, missingRequired: 1, invalidCount: 0, warningCount: 0 },
          checks: [
            {
              key: "PAYPACK_WEBHOOK_SECRET",
              label: "Paypack Webhook Secret",
              category: "paypack",
              required: true,
              status: "missing",
              summary: "Missing PAYPACK_WEBHOOK_SECRET.",
            },
          ],
        },
        firestore: { ok: true, latencyMs: 30, httpStatus: 200 },
        paypack: { ok: false, status: "error", httpStatus: 401, latencyMs: 40, stage: "auth", error: "Paypack auth failed (401)", hint: "Check secret" },
        pesapal: { ok: true, status: "ok", httpStatus: 200, latencyMs: 50, stage: null, error: null, hint: null },
        webhookSelfTest: {
          ok: false,
          secretConfigured: false,
          paypackWebhookUrl: "https://payments.api.agaseke.me/api/payments/webhooks/paypack",
          pesapalWebhookUrl: "https://payments.api.agaseke.me/api/payments/webhooks/pesapal",
          signatureVerified: false,
          eventVerified: false,
          error: "PAYPACK_WEBHOOK_SECRET is missing.",
          hint: "Set PAYPACK_WEBHOOK_SECRET",
        },
      },
      appEnvChecks: [],
      recentErrors: [
        {
          id: "log:1",
          source: "activityLogs",
          level: "error",
          ref: "pp-airtel-400",
          message: "Momo webhook rejected",
          error: "CURRENCY_MISMATCH",
          createdAt: "2026-12-10T10:00:00.000Z",
        },
      ],
    };

    vi.doMock("@/db/firebase", () => ({
      auth: {
        currentUser: {
          email: "admin@agaseke.me",
          uid: "admin-1",
          getIdToken: vi.fn(async () => "admin-tok"),
        },
      },
    }));

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/admin/payments/diagnostics") {
          return new Response(JSON.stringify(report), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            httpStatus: 200,
            wafBlocked: false,
            diagnosticsDeployed: true,
            checkedAt: "2026-12-11T00:01:00.000Z",
            paypack: { ok: true, status: "ok", httpStatus: 200, latencyMs: 25, stage: null, error: null, hint: null },
            pesapal: { ok: true, status: "ok", httpStatus: 200, latencyMs: 30, stage: null, error: null, hint: null },
            webhookSelfTest: {
              ok: true,
              secretConfigured: true,
              paypackWebhookUrl: "https://payments.api.agaseke.me/api/payments/webhooks/paypack",
              pesapalWebhookUrl: "https://payments.api.agaseke.me/api/payments/webhooks/pesapal",
              signatureVerified: true,
              eventVerified: true,
              error: null,
              hint: null,
            },
            transaction: null,
            error: null,
            hint: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const { default: AdminPaymentsConfigTab } = await import(
      "@/components/pages/Dashboards/Admin/AdminPaymentsConfigTab"
    );
    render(<AdminPaymentsConfigTab />);

    await waitFor(() => {
      expect(screen.getAllByText("PAYPACK_WEBHOOK_SECRET").length).toBeGreaterThan(0);
    });
    expect(screen.getByText("CURRENCY_MISMATCH")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Run Payments Test/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/All payment providers & webhook self-tests passed/i),
      ).toBeInTheDocument();
    });
  });
});
