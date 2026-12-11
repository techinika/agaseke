"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Database,
  HelpCircle,
  Play,
  RefreshCw,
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
  type BadgeTone,
} from "@/components/ui";
import {
  getPaymentsWorkerUrl,
  probePaymentsWorkerDiagnostics,
  runPaymentsWorkerTest,
  type PaymentsConfigCheck,
  type PaymentsConfigStatus,
  type PaymentsDiagnosticsReport,
  type PaymentsLiveTestResult,
} from "@/lib/admin/paymentsDiagnostics";
import { cn } from "@/lib/cn";

const CONFIG_STATUS_META: Record<
  PaymentsConfigStatus,
  { label: string; tone: BadgeTone }
> = {
  ok: { label: "Configured", tone: "success" },
  defaulted: { label: "Defaulted", tone: "neutral" },
  missing: { label: "Missing", tone: "danger" },
  invalid: { label: "Invalid", tone: "danger" },
};

function ConfigStatusBadge({ check }: { check: PaymentsConfigCheck }) {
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

export default function AdminPaymentsConfigTab() {
  const [txRef, setTxRef] = useState("");
  const [runningTest, setRunningTest] = useState(false);
  const [testResult, setTestResult] = useState<PaymentsLiveTestResult | null>(null);

  const [report, setReport] = useState<PaymentsDiagnosticsReport | null>(null);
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
        setDiagnosticsError(
          "Admin session required to inspect Payments worker diagnostics.",
        );
        return;
      }

      const res = await fetch("/api/admin/payments/diagnostics", {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
      });

      const payload = (await res.json().catch(() => null)) as
        | (PaymentsDiagnosticsReport & { error?: string })
        | null;

      if (!res.ok || !payload || !payload.worker) {
        setDiagnosticsError(
          payload?.error || `Failed to load Payments diagnostics (HTTP ${res.status})`,
        );
        return;
      }

      if (payload.worker.wafBlocked) {
        const directProbe = await probePaymentsWorkerDiagnostics({
          workerUrl: payload.worker.workerUrl || getPaymentsWorkerUrl(),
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
        err instanceof Error
          ? err.message
          : "Unable to reach Payments diagnostics endpoint.",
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

  const handleRunTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunningTest(true);
    setTestResult(null);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        toast.error("Admin session expired. Please sign in again.");
        return;
      }

      const cleanRef = txRef.trim();
      const res = await fetch("/api/admin/payments/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
        body: JSON.stringify({
          ...(cleanRef ? { txRef: cleanRef } : {}),
        }),
      });

      let result = (await res.json().catch(() => null)) as PaymentsLiveTestResult | null;
      if (!result) {
        result = {
          ok: false,
          httpStatus: res.status,
          wafBlocked: false,
          diagnosticsDeployed: false,
          checkedAt: new Date().toISOString(),
          paypack: null,
          pesapal: null,
          webhookSelfTest: null,
          transaction: null,
          error: `Payments test request failed (HTTP ${res.status})`,
          hint: null,
        };
      }

      if (result.wafBlocked) {
        const directResult = await runPaymentsWorkerTest({
          txRef: cleanRef || undefined,
          workerUrl: getPaymentsWorkerUrl(),
          authorizationHeader: `Bearer ${token}`,
        });
        if (directResult.ok || directResult.diagnosticsDeployed || !directResult.wafBlocked) {
          result = directResult;
        }
      }

      setTestResult(result);
      if (result.ok) {
        toast.success("Payments providers & webhook verification passed.");
      } else {
        toast.error(result.error || "Payments verification found an issue.");
      }

      void loadDiagnostics(false);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to run payments verification";
      setTestResult({
        ok: false,
        httpStatus: null,
        wafBlocked: false,
        diagnosticsDeployed: false,
        checkedAt: new Date().toISOString(),
        paypack: null,
        pesapal: null,
        webhookSelfTest: null,
        transaction: null,
        error: msg,
        hint: null,
      });
      toast.error(msg);
    } finally {
      setRunningTest(false);
    }
  };

  const worker = report?.worker ?? null;
  const allChecks: PaymentsConfigCheck[] = [
    ...(worker?.environment?.checks ?? []),
    ...(report?.appEnvChecks ?? []),
  ];

  const missingOrInvalidChecks = allChecks.filter(
    (c) => (c.required && c.status === "missing") || c.status === "invalid",
  );

  return (
    <div className="space-y-6">
      {/* 1. Test Payments Providers, Webhooks & Optional Transaction Trace */}
      <Card className="p-6">
        <div className="border-b border-line pb-4">
          <div className="flex items-center gap-2">
            <CreditCard className="size-5 text-brand-strong" aria-hidden="true" />
            <h2 className="text-subhead font-bold text-fg">
              Test Payments Providers &amp; Webhooks
            </h2>
          </div>
          <p className="mt-1 text-body text-muted-fg">
            Runs a live authentication check against{" "}
            <span className="font-semibold text-fg">Paypack</span> and{" "}
            <span className="font-semibold text-fg">Pesapal</span>, verifies{" "}
            <span className="font-mono text-fg">PAYPACK_WEBHOOK_SECRET</span> HMAC
            verification, and optionally traces a transaction in Firestore and Paypack.
          </p>
        </div>

        <form onSubmit={handleRunTest} className="mt-5 space-y-4">
          <Input
            label="Transaction Reference to Trace (Optional)"
            type="text"
            maxLength={120}
            value={txRef}
            onChange={(e) => setTxRef(e.target.value)}
            placeholder="e.g. Paypack ref or AGS-CARD-..."
            hint="Leave blank to test provider credentials and webhook signature/currency verification without inspecting a specific transaction."
          />

          <div className="grid grid-cols-1 gap-3 rounded-control border border-line bg-surface-raised p-3.5 text-caption sm:grid-cols-2">
            <div>
              <p className="text-muted-fg">Paypack Webhook Endpoint</p>
              <p className="mt-0.5 break-all font-mono font-semibold text-fg">
                {worker?.webhookUrls?.paypack ||
                  `${getPaymentsWorkerUrl()}/api/payments/webhooks/paypack`}
              </p>
            </div>
            <div>
              <p className="text-muted-fg">Pesapal IPN Endpoint</p>
              <p className="mt-0.5 break-all font-mono font-semibold text-fg">
                {worker?.webhookUrls?.pesapal ||
                  `${getPaymentsWorkerUrl()}/api/payments/webhooks/pesapal`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-caption text-muted-fg">
              Target worker:{" "}
              <span className="font-mono text-fg">
                {worker?.workerUrl || getPaymentsWorkerUrl()}
              </span>
            </p>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={runningTest}
              className="shrink-0 whitespace-nowrap"
              leadingIcon={<Play className="size-4" aria-hidden="true" />}
            >
              Run Payments Test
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
              <div className="min-w-0 flex-1 space-y-3">
                <p className="text-label font-bold">
                  {testResult.ok
                    ? "All payment providers & webhook self-tests passed"
                    : testResult.error || "Payments provider & webhook test reported an error"}
                </p>

                {testResult.hint && (
                  <p className="rounded-control bg-surface px-3 py-2 text-caption text-fg">
                    <span className="font-semibold">Suggested fix: </span>
                    {testResult.hint}
                  </p>
                )}

                {(testResult.paypack || testResult.pesapal || testResult.webhookSelfTest) && (
                  <div className="grid grid-cols-1 gap-3 text-caption text-fg sm:grid-cols-3">
                    {testResult.paypack && (
                      <div className="rounded-control border border-line bg-surface p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">Paypack Auth</span>
                          <Badge tone={testResult.paypack.ok ? "success" : "danger"}>
                            {testResult.paypack.ok ? "OK" : "Failed"}
                          </Badge>
                        </div>
                        <p className="mt-1 tabular-nums text-muted-fg">
                          Latency: {testResult.paypack.latencyMs}ms
                          {testResult.paypack.httpStatus !== null
                            ? ` · HTTP ${testResult.paypack.httpStatus}`
                            : ""}
                        </p>
                        {testResult.paypack.error && (
                          <p className="mt-1 text-danger">{testResult.paypack.error}</p>
                        )}
                      </div>
                    )}

                    {testResult.pesapal && (
                      <div className="rounded-control border border-line bg-surface p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">Pesapal Auth</span>
                          <Badge tone={testResult.pesapal.ok ? "success" : "danger"}>
                            {testResult.pesapal.ok ? "OK" : "Failed"}
                          </Badge>
                        </div>
                        <p className="mt-1 tabular-nums text-muted-fg">
                          Latency: {testResult.pesapal.latencyMs}ms
                          {testResult.pesapal.httpStatus !== null
                            ? ` · HTTP ${testResult.pesapal.httpStatus}`
                            : ""}
                        </p>
                        {testResult.pesapal.error && (
                          <p className="mt-1 text-danger">{testResult.pesapal.error}</p>
                        )}
                      </div>
                    )}

                    {testResult.webhookSelfTest && (
                      <div className="rounded-control border border-line bg-surface p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">Webhook HMAC</span>
                          <Badge
                            tone={testResult.webhookSelfTest.ok ? "success" : "danger"}
                          >
                            {testResult.webhookSelfTest.ok ? "Verified" : "Failed"}
                          </Badge>
                        </div>
                        <p className="mt-1 text-muted-fg">
                          Signature:{" "}
                          {testResult.webhookSelfTest.signatureVerified ? "Pass" : "Fail"} ·
                          Payload: {testResult.webhookSelfTest.eventVerified ? "Pass" : "Fail"}
                        </p>
                        {testResult.webhookSelfTest.error && (
                          <p className="mt-1 text-danger">
                            {testResult.webhookSelfTest.error}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {testResult.transaction && (
                  <div className="rounded-control border border-line bg-surface p-3 text-caption text-fg">
                    <p className="font-bold">
                      Transaction Trace: {testResult.transaction.ref}
                    </p>
                    {!testResult.transaction.found ? (
                      <p className="mt-1 text-danger">
                        No Firestore document matched reference &ldquo;
                        {testResult.transaction.ref}&rdquo;.
                      </p>
                    ) : (
                      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <div>
                          <span className="text-muted-fg">Firestore Status: </span>
                          <span className="font-semibold">
                            {testResult.transaction.status}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-fg">Amount: </span>
                          <span className="font-semibold tabular-nums">
                            {testResult.transaction.amount ?? "—"}{" "}
                            {testResult.transaction.currency || ""}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-fg">Credit Marker: </span>
                          <span className="font-semibold">
                            {testResult.transaction.creditMarkerExists ? "Created" : "Missing"}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-fg">Dispatch Outbox: </span>
                          <span className="font-semibold">
                            {testResult.transaction.dispatchStatus || "None"}
                          </span>
                        </div>
                        {testResult.transaction.paypackStatus && (
                          <div>
                            <span className="text-muted-fg">Paypack Status: </span>
                            <span className="font-semibold">
                              {testResult.transaction.paypackStatus}
                            </span>
                          </div>
                        )}
                        {testResult.transaction.dispatchError && (
                          <div className="sm:col-span-3 text-danger">
                            Dispatch Error: {testResult.transaction.dispatchError}
                          </div>
                        )}
                        {testResult.transaction.paypackError && (
                          <div className="sm:col-span-3 text-danger">
                            Paypack Lookup: {testResult.transaction.paypackError}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* 2. Payments Worker Health & Configuration Matrix */}
      <Card className="p-6">
        <div className="flex flex-col gap-3 border-b border-line pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Server className="size-5 text-brand-strong" aria-hidden="true" />
              <h2 className="text-subhead font-bold text-fg">
                Payments Worker Health &amp; Configuration
              </h2>
            </div>
            <p className="mt-1 text-caption text-muted-fg">
              Inspects Paypack secrets, Pesapal keys, webhook secret, domain worker
              routing URLs, and Firestore connectivity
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
            className="shrink-0 whitespace-nowrap"
            leadingIcon={<RefreshCw className="size-3.5" aria-hidden="true" />}
          >
            Run Diagnostics
          </Button>
        </div>

        {loadingDiagnostics && !report ? (
          <div className="py-8 text-center text-label text-muted-fg">
            Inspecting agaseke-payments configuration, providers, and Firestore…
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

            {worker.status === "ok" && missingOrInvalidChecks.length === 0 ? (
              <div className="flex items-start gap-2.5 rounded-control border border-line bg-success-bg px-4 py-3 text-success">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 text-caption">
                  <p className="text-label font-semibold">
                    agaseke-payments is healthy and all payment providers verified.
                  </p>
                </div>
              </div>
            ) : worker.status === "unverified" ? (
              <div className="flex items-start gap-3 rounded-control border border-line bg-warning-bg px-4 py-3.5 text-warning">
                <HelpCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-label font-bold">
                    Live Payments diagnostics endpoint is not deployed yet on{" "}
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
                      ? `Payments worker issue detected (${worker.stage})`
                      : "Payments worker issue detected"}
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
                <p className="text-caption text-muted-fg">Paypack API</p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  {worker.paypack ? (
                    <Badge tone={worker.paypack.ok ? "success" : "danger"}>
                      {worker.paypack.ok ? "Healthy" : worker.paypack.stage || "Failing"}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">Unavailable</Badge>
                  )}
                  <span className="text-caption tabular-nums text-muted-fg">
                    {worker.paypack ? `${worker.paypack.latencyMs}ms` : "—"}
                  </span>
                </div>
              </div>

              <div className="rounded-control border border-line bg-surface-raised p-3.5">
                <p className="text-caption text-muted-fg">Pesapal API</p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  {worker.pesapal ? (
                    <Badge tone={worker.pesapal.ok ? "success" : "danger"}>
                      {worker.pesapal.ok ? "Healthy" : worker.pesapal.stage || "Failing"}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">Unavailable</Badge>
                  )}
                  <span className="text-caption tabular-nums text-muted-fg">
                    {worker.pesapal ? `${worker.pesapal.latencyMs}ms` : "—"}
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
            </div>

            {allChecks.length > 0 && (
              <div>
                <h3 className="mb-2.5 text-label font-bold text-fg">
                  Worker Variables, Secrets &amp; Routing URLs
                </h3>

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

      {/* 3. Recent Payment, Webhook & Dispatch Errors */}
      <Card className="p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-5 text-brand-strong" aria-hidden="true" />
            <div>
              <h2 className="text-subhead font-bold text-fg">
                Recent Payment, Webhook &amp; Dispatch Errors
              </h2>
              <p className="text-caption text-muted-fg">
                Real failure events recorded by agaseke-payments in Firestore{" "}
                <span className="font-mono">activityLogs</span> and{" "}
                <span className="font-mono">paymentDispatches</span>.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <Link
              href="/admin/transactions"
              className="text-caption font-semibold text-brand-strong hover:underline"
            >
              Open Transactions
            </Link>
            <Link
              href="/admin/logs"
              className="text-caption font-semibold text-brand-strong hover:underline"
            >
              Activity Logs
            </Link>
          </div>
        </div>

        {!report || report.recentErrors.length === 0 ? (
          <div className="mt-4 flex items-center gap-2.5 rounded-control border border-line bg-surface-raised px-4 py-4 text-caption text-muted-fg">
            <Database className="size-4 shrink-0" aria-hidden="true" />
            <span>No recent payment webhook or domain callback errors recorded.</span>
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
                    <Badge tone={entry.level === "error" ? "danger" : "warning"}>
                      {entry.source}
                    </Badge>
                    {entry.ref && (
                      <span className="font-mono font-semibold text-fg">{entry.ref}</span>
                    )}
                    <span className="text-muted-fg">{entry.message}</span>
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
