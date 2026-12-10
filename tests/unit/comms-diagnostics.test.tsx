import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextRequest, NextResponse } from "next/server";
import {
  getAppCommsEnvChecks,
  probeCommsWorkerDiagnostics,
  sendAdminTestEmailToWorker,
  type CommsDiagnosticsReport,
} from "@/lib/admin/commsDiagnostics";

async function loadWorkerModule<T>(relPath: string): Promise<T> {
  return (await import(/* @vite-ignore */ relPath)) as T;
}

describe("comms worker config & error classification", () => {
  it("flags missing/legacy variables without ever exposing secret values", async () => {
    const { inspectCommsConfig } = await loadWorkerModule<{
      inspectCommsConfig: (env: Record<string, unknown>) => {
        summary: { ok: boolean; missingRequired: number; invalidCount: number };
        checks: Array<{ key: string; status: string; summary: string }>;
      };
    }>("../../workers/comms/src/diagnostics");

    const report = inspectCommsConfig({
      AWS_ACCESS_KEY_ID: "AKIA1234567890EXAMPLE",
      AWS_SECRET_ACCESS_KEY: "",
      AWS_REGION: "eu-north-1",
      FROM_EMAIL: "no-reply@comms.agaseke.me",
      FIREBASE_PROJECT_ID: "agaseke4creators",
      FIREBASE_API_KEY: "AIzaSySecretApiKey1234567890",
      FIREBASE_CLIENT_EMAIL: "svc@agaseke4creators.iam.gserviceaccount.com",
      FIREBASE_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----",
      INTERNAL_AUTH_SECRET: "super-secret-internal-token-value",
    });

    expect(report.summary.ok).toBe(false);
    expect(report.summary.missingRequired).toBeGreaterThanOrEqual(1);
    expect(report.summary.invalidCount).toBeGreaterThanOrEqual(1);

    const byKey = Object.fromEntries(report.checks.map((c) => [c.key, c]));
    expect(byKey.AWS_SECRET_ACCESS_KEY.status).toBe("missing");
    expect(byKey.FROM_EMAIL.status).toBe("invalid");
    expect(byKey.FROM_EMAIL.summary).toContain("mail.agaseke.me");
    expect(byKey.AGASEKE_EMAIL_QUEUE.status).toBe("missing");

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("AKIA1234567890EXAMPLE");
    expect(serialized).not.toContain("AIzaSySecretApiKey1234567890");
    expect(serialized).not.toContain("super-secret-internal-token-value");
    expect(serialized).not.toContain("svc@agaseke4creators.iam.gserviceaccount.com");
  });

  it("parses AWS SES errors and classifies stages cleanly", async () => {
    const { classifyCommsError } = await loadWorkerModule<{
      classifyCommsError: (err: unknown) => {
        httpStatus: number;
        awsCode: string | null;
        stage: string;
      };
    }>("../../workers/comms/src/diagnostics");
    const { SesError, parseSesErrorResponse } = await loadWorkerModule<{
      SesError: new (params: {
        message: string;
        httpStatus: number;
        awsCode: string;
        stage: string;
        hint?: string | null;
      }) => Error;
      parseSesErrorResponse: (params: {
        status: number;
        bodyText: string;
        errTypeHeader?: string | null;
        region: string;
        fromEmail: string;
      }) => { awsCode: string; detail: string; stage: string; hint: string | null };
    }>("../../workers/comms/src/ses");

    const parsed = parseSesErrorResponse({
      status: 403,
      bodyText: JSON.stringify({
        message: "The request signature we calculated does not match the signature you provided.",
      }),
      errTypeHeader: "SignatureDoesNotMatch",
      region: "eu-north-1",
      fromEmail: "no-reply@mail.agaseke.me",
    });

    expect(parsed.awsCode).toBe("SignatureDoesNotMatch");
    expect(parsed.stage).toBe("auth");
    expect(parsed.hint).toContain("AWS_SECRET_ACCESS_KEY");

    const classified = classifyCommsError(
      new SesError({
        message: `SES error (403) [${parsed.awsCode}]: ${parsed.detail}`,
        httpStatus: 403,
        awsCode: parsed.awsCode,
        stage: parsed.stage,
        hint: parsed.hint,
      }),
    );

    expect(classified.httpStatus).toBe(502);
    expect(classified.awsCode).toBe("SignatureDoesNotMatch");
    expect(classified.stage).toBe("auth");
  });

  it("validates recipient email addresses on test_email service", async () => {
    const { testEmail } = await loadWorkerModule<{
      testEmail: {
        resolveRecipients: (
          data: Record<string, unknown>,
          env: Record<string, unknown>,
        ) => Promise<unknown>;
      };
    }>("../../workers/comms/src/services/testEmail");

    await expect(
      testEmail.resolveRecipients(
        { to: "not-an-email" },
        {
          FIREBASE_API_KEY: "k",
          FIREBASE_PROJECT_ID: "p",
          FIREBASE_CLIENT_EMAIL: "c@p.iam.gserviceaccount.com",
          FIREBASE_PRIVATE_KEY: "pk",
          FROM_EMAIL: "no-reply@mail.agaseke.me",
          FROM_NAME: "Agaseke",
          APP_URL: "https://agaseke.me",
          ASSETS_URL: "https://agaseke.me",
          AWS_ACCESS_KEY_ID: "AKIA1234567890123456",
          AWS_SECRET_ACCESS_KEY: "secret12345678901234567890",
          INTERNAL_AUTH_SECRET: "internal-secret",
          AGASEKE_EMAIL_QUEUE: {},
        },
      ),
    ).rejects.toThrow(/Invalid test recipient email/);
  });
});

describe("comms diagnostics Next.js helpers & API routes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("checks Next.js app environment variables safely", () => {
    const checks = getAppCommsEnvChecks({
      NEXT_PUBLIC_COMMS_WORKER_URL: "https://comms.api.agaseke.me",
      INTERNAL_AUTH_SECRET: "tiny-val",
    });
    expect(checks[0].status).toBe("ok");
    expect(checks[1].status).toBe("invalid");
    expect(JSON.stringify(checks)).not.toContain("tiny-val");
  });

  it("probes comms worker diagnostics and detects legacy unverified deployments", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ status: "ok", service: "agaseke-comms" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    const result = await probeCommsWorkerDiagnostics({
      workerUrl: "https://comms.api.agaseke.me",
      internalAuthSecret: "secret-value",
      fetchImpl: fetchMock,
    });

    expect(result.status).toBe("unverified");
    expect(result.diagnosticsDeployed).toBe(false);
    expect(result.hint).toContain("wrangler deploy");
  });

  it("surfaces real worker SES error details from sendAdminTestEmailToWorker", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: "SES error (400) [MessageRejected]: Email address is not verified.",
          code: "MessageRejected",
          stage: "ses",
          sesStatus: 400,
          awsCode: "MessageRejected",
          hint: "SES rejected an unverified address.",
        }),
        { status: 502, headers: { "content-type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const result = await sendAdminTestEmailToWorker({
      to: "agasekeforcreators@gmail.com",
      workerUrl: "https://comms.api.agaseke.me",
      internalAuthSecret: "secret-value",
      fetchImpl: fetchMock,
    });

    expect(result.ok).toBe(false);
    expect(result.awsCode).toBe("MessageRejected");
    expect(result.stage).toBe("ses");
    expect(result.hint).toContain("unverified");
  });

  it("enforces admin auth on /api/admin/comms/diagnostics and /api/admin/comms/test-email", async () => {
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () =>
        NextResponse.json({ error: "Admin access required" }, { status: 403 }),
      ),
    }));
    vi.doMock("@/db/firebaseAdmin", () => ({
      adminDb: { collection: vi.fn() },
    }));

    const { GET } = await import("@/app/api/admin/comms/diagnostics/route");
    const { POST } = await import("@/app/api/admin/comms/test-email/route");

    const getRes = await GET(new NextRequest("https://agaseke.me/api/admin/comms/diagnostics"));
    expect(getRes.status).toBe(403);

    const postRes = await POST(
      new NextRequest("https://agaseke.me/api/admin/comms/test-email", {
        method: "POST",
        body: JSON.stringify({ to: "agasekeforcreators@gmail.com" }),
      }),
    );
    expect(postRes.status).toBe(403);
  });

  it("loads diagnostics report + recent sentEmails & activityLogs errors for admins", async () => {
    process.env.INTERNAL_AUTH_SECRET = "very-long-internal-secret-value";
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () => ({
        uid: "admin-1",
        email: "agasekeforcreators@gmail.com",
        isAdmin: true,
      })),
    }));
    vi.doMock("@/db/firebaseAdmin", () => ({
      adminDb: {
        collection: (name: string) => ({
          orderBy: () => ({
            limit: () => ({
              get: async () => {
                if (name === "sentEmails") {
                  return {
                    docs: [
                      {
                        id: "se-1",
                        data: () => ({
                          status: "failed",
                          purpose: "payout_processed",
                          email: "creator@example.com",
                          subject: "Payout processed",
                          error: "SES error (400): MessageRejected",
                          sentAt: new Date("2026-12-10T10:00:00.000Z"),
                        }),
                      },
                    ],
                  };
                }
                return {
                  docs: [
                    {
                      id: "log-1",
                      data: () => ({
                        category: "email",
                        level: "error",
                        purpose: "broadcast",
                        recipients: "all@example.com",
                        subject: "Platform update",
                        error: "AWS SES credentials are not configured",
                        createdAt: new Date("2026-12-10T09:00:00.000Z"),
                      }),
                    },
                  ],
                };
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
            service: "agaseke-comms",
            queueBound: true,
            environment: {
              summary: {
                ok: true,
                total: 1,
                okCount: 1,
                missingRequired: 0,
                invalidCount: 0,
                warningCount: 0,
              },
              checks: [
                {
                  key: "AWS_ACCESS_KEY_ID",
                  label: "AWS Access Key ID",
                  category: "aws",
                  required: true,
                  status: "ok",
                  summary: "Configured (secret redacted).",
                },
              ],
            },
            firestore: { ok: true, latencyMs: 32, httpStatus: 200 },
            ses: {
              ok: true,
              status: "ok",
              stage: null,
              region: "eu-north-1",
              fromEmail: "no-reply@mail.agaseke.me",
              httpStatus: 200,
              awsCode: null,
              sendingEnabled: true,
              productionAccessEnabled: true,
              enforcementStatus: "HEALTHY",
              max24HourSend: 50000,
              sentLast24Hours: 12,
              maxSendRate: 14,
              identityDomain: "mail.agaseke.me",
              identityVerified: true,
              identityStatus: "Verified (DKIM: SUCCESS)",
              latencyMs: 55,
              error: null,
              hint: null,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    const { GET } = await import("@/app/api/admin/comms/diagnostics/route");
    const res = await GET(
      new NextRequest("https://agaseke.me/api/admin/comms/diagnostics", {
        headers: { Authorization: "Bearer admin-tok" },
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as CommsDiagnosticsReport;
    expect(body.worker.status).toBe("ok");
    expect(body.recentErrors).toHaveLength(2);
    expect(body.recentErrors[0].purpose).toBe("payout_processed");
    expect(JSON.stringify(body)).not.toContain("very-long-internal-secret-value");
  });
});

describe("AdminEmailCommsTab UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("renders diagnostics issues and displays live test email delivery feedback", async () => {
    const report: CommsDiagnosticsReport = {
      checkedAt: "2026-12-10T11:00:00.000Z",
      worker: {
        workerUrl: "https://comms.api.agaseke.me",
        workerReachable: true,
        diagnosticsDeployed: true,
        status: "degraded",
        httpStatus: 503,
        stage: "auth",
        wafBlocked: false,
        latencyMs: 84,
        error: "SES (403) [InvalidClientTokenId]: The security token included in the request is invalid.",
        hint: "AWS_ACCESS_KEY_ID was rejected by AWS.",
        checkedAt: "2026-12-10T11:00:00.000Z",
        queueBound: true,
        environment: {
          summary: {
            ok: false,
            total: 2,
            okCount: 1,
            missingRequired: 1,
            invalidCount: 0,
            warningCount: 0,
          },
          checks: [
            {
              key: "AWS_ACCESS_KEY_ID",
              label: "AWS Access Key ID",
              category: "aws",
              required: true,
              status: "ok",
              summary: "Configured (secret redacted).",
            },
            {
              key: "AWS_SECRET_ACCESS_KEY",
              label: "AWS Secret Access Key",
              category: "aws",
              required: true,
              status: "missing",
              summary: "Missing required secret — SigV4 signing unavailable.",
            },
          ],
        },
        firestore: { ok: true, latencyMs: 28, httpStatus: 200 },
        ses: {
          ok: false,
          status: "error",
          stage: "auth",
          region: "eu-north-1",
          fromEmail: "no-reply@mail.agaseke.me",
          httpStatus: 403,
          awsCode: "InvalidClientTokenId",
          sendingEnabled: null,
          productionAccessEnabled: null,
          enforcementStatus: null,
          max24HourSend: null,
          sentLast24Hours: null,
          maxSendRate: null,
          identityDomain: "mail.agaseke.me",
          identityVerified: null,
          identityStatus: null,
          latencyMs: 42,
          error: "SES (403) [InvalidClientTokenId]: The security token included in the request is invalid.",
          hint: "AWS_ACCESS_KEY_ID was rejected by AWS.",
        },
      },
      appEnvChecks: [],
      recentErrors: [
        {
          id: "sent:1",
          source: "sentEmails",
          purpose: "welcome_creator",
          recipient: "creator@example.com",
          subject: "Welcome to Agaseke",
          error: "SES error (403) [SignatureDoesNotMatch]",
          createdAt: "2026-12-10T10:30:00.000Z",
        },
      ],
    };

    vi.doMock("@/db/firebase", () => ({
      auth: {
        currentUser: {
          email: "agasekeforcreators@gmail.com",
          uid: "admin-1",
          getIdToken: vi.fn(async () => "admin-id-token"),
        },
      },
    }));

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/admin/comms/diagnostics") {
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
            messageId: "010f0199-test-msg-id",
            from: "Agaseke <no-reply@mail.agaseke.me>",
            to: "agasekeforcreators@gmail.com",
            region: "eu-north-1",
            durationMs: 112,
            error: null,
            code: null,
            stage: null,
            sesStatus: 200,
            awsCode: null,
            hint: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const { default: AdminEmailCommsTab } = await import(
      "@/components/pages/Dashboards/Admin/AdminEmailCommsTab"
    );
    render(<AdminEmailCommsTab />);

    await waitFor(() => {
      expect(screen.getAllByText("AWS_SECRET_ACCESS_KEY").length).toBeGreaterThan(0);
    });

    expect(screen.getAllByText(/InvalidClientTokenId/).length).toBeGreaterThan(0);
    expect(screen.getByText(/SignatureDoesNotMatch/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Send Test Email/i }));

    await waitFor(() => {
      expect(
        screen.getByText("Test email delivered to agasekeforcreators@gmail.com"),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("010f0199-test-msg-id")).toBeInTheDocument();
  });
});
