"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  HelpCircle,
  Mail,
  RefreshCw,
  Send,
  Server,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/db/firebase";
import {
  Badge,
  Button,
  Card,
  Input,
  Textarea,
  type BadgeTone,
} from "@/components/ui";
import {
  getCommsWorkerUrl,
  probeCommsWorkerDiagnostics,
  sendAdminTestEmailToWorker,
  type AdminTestEmailResult,
  type CommsConfigCheck,
  type CommsConfigStatus,
  type CommsDiagnosticsReport,
} from "@/lib/admin/commsDiagnostics";
import { cn } from "@/lib/cn";

const CONFIG_STATUS_META: Record<
  CommsConfigStatus,
  { label: string; tone: BadgeTone }
> = {
  ok: { label: "Configured", tone: "success" },
  defaulted: { label: "Defaulted", tone: "neutral" },
  missing: { label: "Missing", tone: "danger" },
  invalid: { label: "Invalid", tone: "danger" },
};

function ConfigStatusBadge({ check }: { check: CommsConfigCheck }) {
  const effectiveTone: BadgeTone =
    !check.required && check.status === "missing"
      ? "warning"
      : CONFIG_STATUS_META[check.status].tone;

  return (
    <Badge tone={effectiveTone}>
      {check.status === "ok" ? (
        <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
      ) : check.status === "defaulted" || (!check.required && check.status === "missing") ? (
        <HelpCircle className="size-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <XCircle className="size-3.5 shrink-0" aria-hidden="true" />
      )}
      <span>{CONFIG_STATUS_META[check.status].label}</span>
    </Badge>
  );
}

export default function AdminEmailCommsTab() {
  const defaultRecipient =
    auth.currentUser?.email ||
    process.env.NEXT_PUBLIC_ADMIN_EMAIL ||
    "agasekeforcreators@gmail.com";

  const [customRecipient, setCustomRecipient] = useState<string | null>(null);
  const recipient = customRecipient ?? defaultRecipient;
  const setRecipient = (value: string) => setCustomRecipient(value);
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [sendingTest, setSendingTest] = useState(false);
  const [testResult, setTestResult] = useState<AdminTestEmailResult | null>(null);

  const [report, setReport] = useState<CommsDiagnosticsReport | null>(null);
  const [loadingDiagnostics, setLoadingDiagnostics] = useState(true);
  const [refreshingDiagnostics, setRefreshingDiagnostics] = useState(false);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);

  const loadDiagnostics = useCallback(async (isManual = false) => {
    if (isManual) {
      setRefreshingDiagnostics(true);
    }
    setDiagnosticsError(null);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        setDiagnosticsError("Admin session required to inspect Comms worker diagnostics.");
        return;
      }

      const res = await fetch("/api/admin/comms/diagnostics", {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
      });

      const payload = (await res.json().catch(() => null)) as
        | (CommsDiagnosticsReport & { error?: string })
        | null;

      if (!res.ok || !payload || !payload.worker) {
        setDiagnosticsError(
          payload?.error || `Failed to load Comms diagnostics (HTTP ${res.status})`,
        );
        return;
      }

      if (payload.worker.wafBlocked) {
        const directProbe = await probeCommsWorkerDiagnostics({
          workerUrl: payload.worker.workerUrl || getCommsWorkerUrl(),
          authorizationHeader: `Bearer ${token}`,
        });
        if (directProbe.workerReachable || directProbe.stage !== "network") {
          setReport({
            ...payload,
            worker: directProbe,
          });
          return;
        }
      }

      setReport(payload);
    } catch (err) {
      setDiagnosticsError(
        err instanceof Error ? err.message : "Unable to reach Comms diagnostics endpoint.",
      );
    } finally {
      setLoadingDiagnostics(false);
      setRefreshingDiagnostics(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void loadDiagnostics(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadDiagnostics]);

  const handleSendTestEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetEmail = recipient.trim();
    if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      toast.error("Enter a valid recipient email address.");
      return;
    }

    setSendingTest(true);
    setTestResult(null);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Admin session expired. Please sign in again.");
        return;
      }

      const res = await fetch("/api/admin/comms/test-email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
        body: JSON.stringify({
          to: targetEmail,
          subject: subject.trim() || undefined,
          message: message.trim() || undefined,
        }),
      });

      let result = (await res.json().catch(() => null)) as AdminTestEmailResult | null;

      if (!result) {
        result = {
          ok: false,
          httpStatus: res.status,
          wafBlocked: false,
          messageId: null,
          from: null,
          to: targetEmail,
          region: null,
          durationMs: 0,
          error: `Test email request failed (HTTP ${res.status})`,
          code: "InvalidResponse",
          stage: "internal",
          sesStatus: null,
          awsCode: null,
          hint: null,
        };
      }

      if (result.wafBlocked) {
        const directResult = await sendAdminTestEmailToWorker({
          to: targetEmail,
          subject: subject.trim() || undefined,
          message: message.trim() || undefined,
          triggeredBy: auth.currentUser?.email || auth.currentUser?.uid || "Admin",
          workerUrl: getCommsWorkerUrl(),
          authorizationHeader: `Bearer ${token}`,
        });
        if (directResult.ok || directResult.stage !== "network") {
          result = directResult;
        }
      }

      setTestResult(result);
      if (result.ok) {
        toast.success(`Test email delivered to ${result.to}`);
      } else {
        toast.error(result.error || "Test email delivery failed");
      }

      void loadDiagnostics(false);
    } catch (err) {
      const fallbackError =
        err instanceof Error ? err.message : "Failed to dispatch test email";
      setTestResult({
        ok: false,
        httpStatus: null,
        wafBlocked: false,
        messageId: null,
        from: null,
        to: targetEmail,
        region: null,
        durationMs: 0,
        error: fallbackError,
        code: "ClientError",
        stage: "network",
        sesStatus: null,
        awsCode: null,
        hint: null,
      });
      toast.error(fallbackError);
    } finally {
      setSendingTest(false);
    }
  };

  const worker = report?.worker ?? null;
  const allChecks: CommsConfigCheck[] = [
    ...(worker?.environment?.checks ?? []),
    ...(report?.appEnvChecks ?? []),
  ];

  const missingOrInvalidChecks = allChecks.filter(
    (c) => (c.required && c.status === "missing") || c.status === "invalid",
  );

  return (
    <div className="space-y-6">
      {/* 1. Test Email Delivery */}
      <Card className="p-6">
        <div className="border-b border-line pb-4">
          <div className="flex items-center gap-2">
            <Mail className="size-5 text-brand-strong" aria-hidden="true" />
            <h2 className="text-subhead font-bold text-fg">
              Test Email Delivery
            </h2>
          </div>
          <p className="mt-1 text-body text-muted-fg">
            Send a live synchronous test email through the{" "}
            <span className="font-semibold text-fg">agaseke-comms</span> Cloudflare
            Worker and Amazon SES to verify keys, sender identity, and inbox delivery.
          </p>
        </div>

        <form onSubmit={handleSendTestEmail} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Input
              label="Recipient Email"
              type="email"
              required
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder="agasekeforcreators@gmail.com"
              hint="If Amazon SES is in Sandbox mode, use a verified recipient email."
            />
            <Input
              label="Custom Subject (Optional)"
              type="text"
              maxLength={140}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Agaseke Comms & SES Test Email"
            />
          </div>

          <Textarea
            label="Test Note (Optional)"
            rows={2}
            maxLength={2000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Optional note included in the test email body..."
          />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-caption text-muted-fg">
              Target worker:{" "}
              <span className="font-mono text-fg">
                {worker?.workerUrl || getCommsWorkerUrl()}
              </span>
            </p>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={sendingTest}
              className="whitespace-nowrap shrink-0"
              leadingIcon={<Send className="size-4" aria-hidden="true" />}
            >
              Send Test Email
            </Button>
          </div>
        </form>

        {testResult && (
          <div
            role={testResult.ok ? "status" : "alert"}
            className={cn(
              "mt-5 rounded-control border border-line p-4",
              testResult.ok
                ? "bg-success-bg text-success"
                : "bg-danger-bg text-danger",
            )}
          >
            <div className="flex items-start gap-3">
              {testResult.ok ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              ) : (
                <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-label font-bold">
                  {testResult.ok
                    ? `Test email delivered to ${testResult.to}`
                    : `Test email failed${testResult.stage ? ` (${testResult.stage})` : ""}`}
                </p>

                {testResult.ok ? (
                  <div className="grid grid-cols-1 gap-2 text-caption text-fg sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <span className="text-muted-fg">Message ID: </span>
                      <span className="break-all font-mono font-semibold">
                        {testResult.messageId || "Accepted"}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-fg">From: </span>
                      <span className="font-semibold">
                        {testResult.from || "Default sender"}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-fg">Region: </span>
                      <span className="font-semibold">
                        {testResult.region || "eu-north-1"}
                      </span>
                    </div>
                    <div className="tabular-nums">
                      <span className="text-muted-fg">Latency: </span>
                      <span className="font-semibold">{testResult.durationMs}ms</span>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5 text-caption text-fg">
                    <p className="font-medium text-danger">{testResult.error}</p>
                    <div className="flex flex-wrap gap-3 tabular-nums text-muted-fg">
                      {testResult.httpStatus !== null && (
                        <span>Worker HTTP: {testResult.httpStatus}</span>
                      )}
                      {testResult.sesStatus !== null && (
                        <span>SES HTTP: {testResult.sesStatus}</span>
                      )}
                      {(testResult.awsCode || testResult.code) && (
                        <span>Code: {testResult.awsCode || testResult.code}</span>
                      )}
                      <span>Elapsed: {testResult.durationMs}ms</span>
                    </div>
                    {testResult.hint && (
                      <p className="rounded-control bg-surface px-3 py-2 text-caption text-fg">
                        <span className="font-semibold">Suggested fix: </span>
                        {testResult.hint}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* 2. Comms Worker Diagnostics & Env Checklist */}
      <Card className="p-6">
        <div className="flex flex-col gap-3 border-b border-line pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Server className="size-5 text-brand-strong" aria-hidden="true" />
              <h2 className="text-subhead font-bold text-fg">
                Comms Worker Health &amp; Configuration
              </h2>
            </div>
            <p className="mt-1 text-caption text-muted-fg">
              Inspects missing secrets, Amazon SES credentials &amp; sender domain status,
              Firestore access, and queue bindings
              {report?.checkedAt
                ? ` · Last checked ${new Date(report.checkedAt).toLocaleTimeString()}`
                : ""}
            </p>
          </div>

          <Button
            size="sm"
            variant="secondary"
            loading={refreshingDiagnostics}
            onClick={() => void loadDiagnostics(true)}
            className="whitespace-nowrap shrink-0"
            leadingIcon={<RefreshCw className="size-3.5" aria-hidden="true" />}
          >
            Run Diagnostics
          </Button>
        </div>

        {loadingDiagnostics && !report ? (
          <div className="py-8 text-center text-label text-muted-fg">
            Inspecting agaseke-comms configuration, Amazon SES, and Firestore…
          </div>
        ) : diagnosticsError && !report ? (
          <div className="mt-4 rounded-control border border-line bg-danger-bg p-4 text-label text-danger">
            <p className="font-semibold">Diagnostics could not complete</p>
            <p className="mt-1 text-caption">{diagnosticsError}</p>
          </div>
        ) : report && worker ? (
          <div className="mt-5 space-y-5">
            {diagnosticsError && (
              <div className="rounded-control border border-line bg-warning-bg px-4 py-3 text-caption text-warning">
                Last refresh warning: {diagnosticsError}
              </div>
            )}

            {/* Status summary banner */}
            {worker.status === "ok" && missingOrInvalidChecks.length === 0 ? (
              <div className="flex items-start gap-2.5 rounded-control border border-line bg-success-bg px-4 py-3 text-success">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 text-caption">
                  <p className="text-label font-semibold">
                    agaseke-comms is healthy and ready to send emails.
                  </p>
                  {worker.ses?.productionAccessEnabled === false && (
                    <p className="mt-0.5 text-fg">
                      Note: Amazon SES is still in Sandbox mode — only verified recipients
                      can receive messages until production access is enabled.
                    </p>
                  )}
                </div>
              </div>
            ) : worker.status === "unverified" ? (
              <div className="flex items-start gap-3 rounded-control border border-line bg-warning-bg px-4 py-3.5 text-warning">
                <HelpCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-label font-bold">
                    Live Comms diagnostics endpoint is not deployed yet on{" "}
                    {worker.workerUrl}
                  </p>
                  <p className="mt-0.5 text-caption text-fg">
                    {worker.error} {worker.hint}
                  </p>
                </div>
              </div>
            ) : (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-control border border-line bg-danger-bg px-4 py-3.5 text-danger"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 space-y-1">
                  <p className="text-label font-bold">
                    {worker.stage
                      ? `Comms worker issue detected (${worker.stage})`
                      : "Comms worker issue detected"}
                  </p>
                  <p className="text-caption text-fg">
                    {worker.error ||
                      `${missingOrInvalidChecks.length} configuration issue(s) need attention.`}
                  </p>
                  {worker.hint && (
                    <p className="text-caption text-muted-fg">
                      <span className="font-semibold text-fg">How to fix: </span>
                      {worker.hint}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Subsystem overview metrics */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-control border border-line bg-surface-raised p-3.5">
                <p className="text-caption text-muted-fg">Worker Connection</p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <Badge tone={worker.workerReachable ? "success" : "danger"}>
                    {worker.workerReachable ? "Reachable" : "Unreachable"}
                  </Badge>
                  <span className="text-caption tabular-nums text-muted-fg">
                    {worker.latencyMs}ms
                  </span>
                </div>
              </div>

              <div className="rounded-control border border-line bg-surface-raised p-3.5">
                <p className="text-caption text-muted-fg">Amazon SES</p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  {worker.ses ? (
                    <Badge
                      tone={
                        worker.ses.status === "ok"
                          ? "success"
                          : worker.ses.status === "warning"
                            ? "warning"
                            : "danger"
                      }
                    >
                      {worker.ses.status === "ok"
                        ? "Healthy"
                        : worker.ses.status === "warning"
                          ? "Warning"
                          : worker.ses.awsCode || "Failing"}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">Unavailable</Badge>
                  )}
                  <span className="text-caption tabular-nums text-muted-fg">
                    {worker.ses?.region || "—"}
                  </span>
                </div>
              </div>

              <div className="rounded-control border border-line bg-surface-raised p-3.5">
                <p className="text-caption text-muted-fg">Firestore REST</p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  {worker.firestore ? (
                    <Badge tone={worker.firestore.ok ? "success" : "danger"}>
                      {worker.firestore.ok
                        ? "Connected"
                        : worker.firestore.stage || "Failing"}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">Unavailable</Badge>
                  )}
                  <span className="text-caption tabular-nums text-muted-fg">
                    {worker.firestore ? `${worker.firestore.latencyMs}ms` : "—"}
                  </span>
                </div>
              </div>

              <div className="rounded-control border border-line bg-surface-raised p-3.5">
                <p className="text-caption text-muted-fg">Bulk Email Queue</p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  {worker.queueBound === null ? (
                    <Badge tone="neutral">Unknown</Badge>
                  ) : (
                    <Badge tone={worker.queueBound ? "success" : "warning"}>
                      {worker.queueBound ? "Bound" : "Inline fallback"}
                    </Badge>
                  )}
                </div>
              </div>
            </div>

            {/* SES details */}
            {worker.ses && (
              <div className="rounded-control border border-line bg-canvas p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-label font-bold text-fg">
                    Amazon SES Live Inspection
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 text-caption">
                    {worker.ses.productionAccessEnabled !== null && (
                      <Badge
                        tone={worker.ses.productionAccessEnabled ? "success" : "warning"}
                      >
                        {worker.ses.productionAccessEnabled ? "Production Access" : "Sandbox Mode"}
                      </Badge>
                    )}
                    {worker.ses.identityVerified !== null && (
                      <Badge tone={worker.ses.identityVerified ? "success" : "danger"}>
                        {worker.ses.identityVerified
                          ? `${worker.ses.identityDomain} Verified`
                          : `${worker.ses.identityDomain} Unverified`}
                      </Badge>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 text-caption sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <p className="text-muted-fg">Sender Address</p>
                    <p className="mt-0.5 font-semibold text-fg">
                      {worker.ses.fromEmail || "Missing FROM_EMAIL"}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted-fg">Identity Status</p>
                    <p className="mt-0.5 font-semibold text-fg">
                      {worker.ses.identityStatus || "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted-fg">24h Quota Used</p>
                    <p className="mt-0.5 font-semibold tabular-nums text-fg">
                      {worker.ses.max24HourSend !== null
                        ? `${Math.round(worker.ses.sentLast24Hours ?? 0).toLocaleString()} / ${Math.round(worker.ses.max24HourSend).toLocaleString()}`
                        : "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted-fg">Max Send Rate</p>
                    <p className="mt-0.5 font-semibold tabular-nums text-fg">
                      {worker.ses.maxSendRate !== null
                        ? `${worker.ses.maxSendRate}/sec`
                        : "—"}
                    </p>
                  </div>
                </div>

                {worker.ses.error && (
                  <p className="mt-3 rounded-control bg-danger-bg px-3 py-2 text-caption text-danger">
                    {worker.ses.error}
                  </p>
                )}
                {worker.ses.hint && (
                  <p className="mt-2 text-caption text-muted-fg">
                    <span className="font-semibold text-fg">Guidance: </span>
                    {worker.ses.hint}
                  </p>
                )}
              </div>
            )}

            {/* Environment variables & secrets matrix */}
            {allChecks.length > 0 && (
              <div>
                <h3 className="mb-2.5 text-label font-bold text-fg">
                  Worker Variables, Secrets &amp; Bindings
                </h3>

                {/* Mobile view */}
                <div className="space-y-2.5 md:hidden">
                  {allChecks.map((check) => (
                    <div
                      key={check.key}
                      className="rounded-control border border-line bg-canvas p-3.5 text-caption"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-mono font-bold text-fg">{check.key}</p>
                          <p className="text-muted-fg">{check.label}</p>
                        </div>
                        <ConfigStatusBadge check={check} />
                      </div>
                      <p className="mt-2 text-fg">{check.summary}</p>
                    </div>
                  ))}
                </div>

                {/* Desktop table */}
                <div className="hidden overflow-x-auto rounded-control border border-line md:block">
                  <table className="w-full min-w-[640px] border-collapse text-left text-caption">
                    <thead className="border-b border-line bg-surface-raised text-muted-fg">
                      <tr>
                        <th className="whitespace-nowrap px-3 py-2.5 font-semibold">Variable</th>
                        <th className="whitespace-nowrap px-3 py-2.5 font-semibold">Setting</th>
                        <th className="whitespace-nowrap px-3 py-2.5 font-semibold">Status</th>
                        <th className="px-3 py-2.5 font-semibold">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {allChecks.map((check) => {
                        const isProblem =
                          (check.required && check.status === "missing") ||
                          check.status === "invalid";
                        return (
                          <tr
                            key={check.key}
                            className={cn(
                              isProblem ? "bg-danger-bg/30" : "hover:bg-surface-raised/50",
                            )}
                          >
                            <td className="whitespace-nowrap px-3 py-2.5 font-mono font-semibold text-fg">
                              {check.key}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-muted-fg">
                              {check.label}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5">
                              <ConfigStatusBadge check={check} />
                            </td>
                            <td
                              className={cn(
                                "px-3 py-2.5",
                                isProblem ? "font-medium text-danger" : "text-muted-fg",
                              )}
                            >
                              {check.summary}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </Card>

      {/* 3. Recent Comms & Email Failures */}
      <Card className="p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-5 text-brand-strong" aria-hidden="true" />
            <div>
              <h2 className="text-subhead font-bold text-fg">
                Recent Email &amp; Comms Worker Errors
              </h2>
              <p className="text-caption text-muted-fg">
                Real failure reasons recorded by agaseke-comms in Firestore{" "}
                <span className="font-mono">sentEmails</span> and{" "}
                <span className="font-mono">activityLogs</span>.
              </p>
            </div>
          </div>
          <Link
            href="/admin/logs"
            className="text-caption font-semibold text-brand-strong hover:underline"
          >
            Open Activity Logs
          </Link>
        </div>

        {!report || report.recentErrors.length === 0 ? (
          <div className="mt-4 flex items-center gap-2.5 rounded-control border border-line bg-surface-raised px-4 py-4 text-caption text-muted-fg">
            <Database className="size-4 shrink-0" aria-hidden="true" />
            <span>No recent failed email deliveries or comms errors recorded.</span>
          </div>
        ) : (
          <div className="mt-4 divide-y divide-line">
            {report.recentErrors.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-col gap-1.5 py-3 text-caption sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="danger">{entry.purpose}</Badge>
                    <span className="font-semibold text-fg">{entry.recipient}</span>
                    <span className="truncate text-muted-fg">· {entry.subject}</span>
                  </div>
                  <p className="break-words font-medium text-danger">{entry.error}</p>
                </div>
                <span className="shrink-0 tabular-nums text-muted-fg">
                  {entry.createdAt
                    ? new Date(entry.createdAt).toLocaleString()
                    : "Unknown time"}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
