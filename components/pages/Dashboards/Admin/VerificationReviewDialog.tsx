"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  FileText,
  Loader,
  Phone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/db/firebase";
import { sendCommsEmail } from "@/lib/commsService";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import type {
  DocumentKind,
  NormalizedVerificationRequest,
} from "@/lib/verificationSchema";

interface ResolvedDocumentState {
  loading: boolean;
  error: string | null;
  hasDocument: boolean;
  url: string | null;
  kind: DocumentKind;
  fileName: string;
}

interface VerificationReviewDialogProps {
  request: NormalizedVerificationRequest | null;
  onClose: () => void;
  onReviewed?: (result: {
    action: "approve" | "reject" | "revoke";
    requestId: string | null;
    uid: string;
    handle: string;
    verified: boolean;
    reason?: string;
  }) => void;
}

const INITIAL_DOC_STATE: ResolvedDocumentState = {
  loading: false,
  error: null,
  hasDocument: false,
  url: null,
  kind: "none",
  fileName: "",
};

function formatPayoutPreference(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower === "momo") return "MTN Mobile Money";
  if (lower === "airtel") return "Airtel Money";
  if (lower === "bank") return "Bank Transfer";
  return raw || "—";
}

export function VerificationReviewDialog({
  request,
  onClose,
  onReviewed,
}: VerificationReviewDialogProps) {
  const [docState, setDocState] = useState<ResolvedDocumentState>(INITIAL_DOC_STATE);
  const [fallbackBlobUrl, setFallbackBlobUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [retryingAuthFetch, setRetryingAuthFetch] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");
  const [revocationReason, setRevocationReason] = useState("");
  const [processingAction, setProcessingAction] = useState<
    "approve" | "reject" | "revoke" | null
  >(null);
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    return () => {
      if (fallbackBlobUrl && fallbackBlobUrl.startsWith("blob:")) {
        URL.revokeObjectURL(fallbackBlobUrl);
      }
    };
  }, [fallbackBlobUrl]);

  const tryAuthenticatedDocumentFetch = useCallback(
    async (url: string): Promise<boolean> => {
      setRetryingAuthFetch(true);
      setPreviewError(null);
      try {
        const token = await auth.currentUser?.getIdToken();
        const headers: Record<string, string> = {};
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        const res = await fetch(url, { headers, cache: "no-store" });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          const serverReason = errBody?.error
            ? `HTTP ${res.status}: ${errBody.error}`
            : `HTTP ${res.status}`;
          if (res.status === 403) {
            setPreviewError(
              `Storage worker rejected the preview (${serverReason}). Verify MEDIA_SIGNING_SECRET matches between the web app and agaseke-upload worker (or redeploy agaseke-upload).`,
            );
          } else {
            setPreviewError(`Unable to load document from storage (${serverReason}).`);
          }
          return false;
        }
        const blob = await res.blob();
        const nextBlobUrl = URL.createObjectURL(blob);
        setFallbackBlobUrl(nextBlobUrl);
        setImageFailed(false);
        return true;
      } catch (err) {
        setPreviewError(
          err instanceof Error
            ? `Failed to fetch document: ${err.message}`
            : "Failed to fetch document from upload storage.",
        );
        return false;
      } finally {
        setRetryingAuthFetch(false);
      }
    },
    [],
  );

  const loadDocument = useCallback(async (target: NormalizedVerificationRequest) => {
    setDocState({ ...INITIAL_DOC_STATE, loading: true });
    setFallbackBlobUrl(null);
    setPreviewError(null);
    setImageFailed(false);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        throw new Error("Admin authentication required to view identity documents");
      }

      const res = await fetch("/api/admin/verification/document", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(target.requestId ? { requestId: target.requestId } : {}),
          ...(target.uid ? { uid: target.uid } : {}),
        }),
      });

      const payload = (await res.json().catch(() => null)) as {
        hasDocument?: boolean;
        url?: string | null;
        kind?: DocumentKind;
        fileName?: string;
        error?: string;
      } | null;

      if (!res.ok) {
        throw new Error(payload?.error || "Unable to load verification document");
      }

      setDocState({
        loading: false,
        error: null,
        hasDocument: Boolean(payload?.hasDocument && payload?.url),
        url: payload?.url || null,
        kind: payload?.kind || target.idDocumentKind || "none",
        fileName: payload?.fileName || target.idDocumentName || "",
      });
    } catch (error) {
      setDocState({
        loading: false,
        error:
          error instanceof Error
            ? error.message
            : "Unable to load verification document",
        hasDocument: false,
        url: null,
        kind: "none",
        fileName: "",
      });
    }
  }, []);

  useEffect(() => {
    if (!request) {
      queueMicrotask(() => {
        setDocState(INITIAL_DOC_STATE);
        setFallbackBlobUrl(null);
        setPreviewError(null);
        setRejectionReason("");
        setRevocationReason("");
        setImageFailed(false);
      });
      return;
    }

    queueMicrotask(() => {
      setRejectionReason(request.rejectionReason || "");
      setRevocationReason("");
      void loadDocument(request);
    });
  }, [request, loadDocument]);

  const handleDecision = async (action: "approve" | "reject" | "revoke") => {
    if (!request) return;

    const cleanReason =
      action === "reject"
        ? rejectionReason.trim()
        : action === "revoke"
          ? revocationReason.trim()
          : "";

    if (action === "revoke" && cleanReason.length < 3) {
      toast.error("Please enter a reason (at least 3 characters) to revoke verification.");
      return;
    }

    setProcessingAction(action);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        throw new Error("Admin authentication required");
      }

      const res = await fetch("/api/admin/verification/review", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(request.requestId ? { requestId: request.requestId } : {}),
          uid: request.uid,
          handle: request.creatorHandle,
          action,
          reason: cleanReason,
        }),
      });

      const payload = (await res.json().catch(() => null)) as {
        error?: string;
        email?: string;
        creatorName?: string;
        handle?: string;
        uid?: string;
        requestId?: string | null;
        verified?: boolean;
      } | null;

      if (!res.ok) {
        throw new Error(payload?.error || `Failed to ${action} verification`);
      }

      const recipientEmail = payload?.email || request.email;
      if (recipientEmail) {
        try {
          await sendCommsEmail("verification_feedback", {
            email: recipientEmail,
            name: payload?.creatorName || request.creatorName,
            approved: action === "approve",
            revoked: action === "revoke",
            reason: cleanReason,
            creatorUid: payload?.uid || request.uid,
            handle: payload?.handle || request.creatorHandle,
          });
        } catch (emailErr) {
          console.warn("Verification updated but creator email failed:", emailErr);
        }
      }

      toast.success(
        action === "approve"
          ? "Verification approved"
          : action === "revoke"
            ? "Verification revoked"
            : "Verification rejected",
      );

      onReviewed?.({
        action,
        requestId: payload?.requestId ?? request.requestId ?? null,
        uid: payload?.uid || request.uid,
        handle: payload?.handle || request.creatorHandle,
        verified: action === "approve",
        reason: cleanReason || undefined,
      });

      onClose();
    } catch (error) {
      console.error("Verification action failed:", error);
      toast.error(
        error instanceof Error ? error.message : "Failed to update verification",
      );
    } finally {
      setProcessingAction(null);
    }
  };

  const isAlreadyVerified = Boolean(request?.creatorVerified);
  const busy = processingAction !== null;

  return (
    <Dialog
      open={Boolean(request)}
      onClose={() => {
        if (!busy) onClose();
      }}
      title="Review KYC Verification"
      description={
        request
          ? `${request.creatorName}${request.creatorHandle ? ` (@${request.creatorHandle})` : ""}`
          : undefined
      }
      size="lg"
      footer={
        request ? (
          <>
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              Close
            </Button>
            {isAlreadyVerified ? (
              <Button
                variant="danger"
                loading={processingAction === "revoke"}
                disabled={busy || revocationReason.trim().length < 3}
                onClick={() => void handleDecision("revoke")}
              >
                Revoke Verification
              </Button>
            ) : (
              <>
                <Button
                  variant="danger"
                  loading={processingAction === "reject"}
                  disabled={busy}
                  onClick={() => void handleDecision("reject")}
                >
                  Reject Request
                </Button>
                <Button
                  variant="primary"
                  loading={processingAction === "approve"}
                  disabled={busy}
                  onClick={() => void handleDecision("approve")}
                  leadingIcon={<ShieldCheck className="size-4" />}
                >
                  Approve Verification
                </Button>
              </>
            )}
          </>
        ) : undefined
      }
    >
      {request && (
        <div className="space-y-5">
          {/* Creator Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-surface-raised p-4">
            <div className="flex min-w-0 items-center gap-3">
              <Avatar
                src={request.creatorProfilePicture}
                name={request.creatorName}
                size="md"
              />
              <div className="min-w-0">
                <p className="truncate text-body font-bold text-fg">
                  {request.creatorName}
                </p>
                <p className="truncate text-caption text-muted-fg">
                  {request.creatorHandle ? `@${request.creatorHandle}` : request.uid}
                  {request.email ? ` · ${request.email}` : ""}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {request.creatorVerified ? (
                <Badge tone="success">
                  <CheckCircle2 className="mr-1 size-3.5" />
                  Already Verified
                </Badge>
              ) : request.status === "pending" ? (
                <Badge tone="warning">
                  <ShieldAlert className="mr-1 size-3.5" />
                  Pending Review
                </Badge>
              ) : request.status === "revoked" ||
                request.creatorVerificationStatus === "revoked" ? (
                <Badge tone="danger">Revoked</Badge>
              ) : request.status === "rejected" ? (
                <Badge tone="danger">Rejected</Badge>
              ) : (
                <Badge tone="neutral">{request.status}</Badge>
              )}
              {(request.phoneVerified || request.schemaVersion < 3) && (
                <Badge tone={request.phoneVerified ? "success" : "neutral"}>
                  <Phone className="mr-1 size-3" />
                  {request.phoneVerified ? "Phone Verified" : "Phone Unverified"}
                </Badge>
              )}
            </div>
          </div>

          {/* Submitted Data Grid */}
          <div className="rounded-control border border-line bg-surface p-4">
            <h3 className="mb-3 text-caption font-bold uppercase tracking-wider text-muted-fg">
              Submitted Verification &amp; Payout Details
            </h3>
            <dl className="grid grid-cols-1 gap-3 text-label sm:grid-cols-2">
              <div>
                <dt className="text-caption text-muted-fg">Preferred Payout Mode</dt>
                <dd className="font-semibold text-fg">
                  {formatPayoutPreference(request.payoutPreference)}
                </dd>
              </div>
              <div>
                <dt className="text-caption text-muted-fg">Country</dt>
                <dd className="font-semibold text-fg">{request.country || "—"}</dd>
              </div>
              {request.payoutCurrency && (
                <div>
                  <dt className="text-caption text-muted-fg">Payout Currency</dt>
                  <dd className="font-semibold text-fg">{request.payoutCurrency}</dd>
                </div>
              )}
              <div>
                <dt className="text-caption text-muted-fg">Bank / Telecom Provider</dt>
                <dd className="font-semibold text-fg">{request.bankName || "—"}</dd>
              </div>
              <div>
                <dt className="text-caption text-muted-fg">Account / Recipient Name</dt>
                <dd className="font-semibold text-fg">{request.accountName || "—"}</dd>
              </div>
              <div>
                <dt className="text-caption text-muted-fg">Account / Phone Number</dt>
                <dd className="font-mono font-semibold text-fg">
                  {request.accountNumber || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-caption text-muted-fg">SWIFT / BIC</dt>
                <dd className="font-mono text-fg">{request.swiftCode || "N/A"}</dd>
              </div>
              {request.phoneNumber && (
                <div>
                  <dt className="text-caption text-muted-fg">Phone Number</dt>
                  <dd className="font-mono text-fg">{request.phoneNumber}</dd>
                </div>
              )}
              <div>
                <dt className="text-caption text-muted-fg">Submitted</dt>
                <dd className="tabular-nums text-fg">
                  {request.submittedAtIso
                    ? new Date(request.submittedAtIso).toLocaleString()
                    : "Legacy submission"}
                </dd>
              </div>
            </dl>

            {request.payoutMethods.length > 0 && (
              <div className="mt-4 space-y-2.5 border-t border-line pt-4">
                <p className="text-caption font-bold uppercase tracking-wider text-muted-fg">
                  Payout Options ({request.payoutMethods.length})
                </p>
                <div className="space-y-2.5">
                  {request.payoutMethods.map((method, idx) => (
                    <div
                      key={method.id || idx}
                      className="rounded-control border border-line bg-surface-raised p-3 text-caption"
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-fg">
                          {method.type === "bank"
                            ? method.bank?.bankName || "International Bank Transfer"
                            : method.mobileMoney?.provider || "Mobile Money"}
                        </span>
                        {method.isPreferred && (
                          <Badge tone="brand">Most preferred</Badge>
                        )}
                      </div>
                      {method.type === "bank" && method.bank ? (
                        <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          <div>
                            <dt className="text-muted-fg">Account Holder</dt>
                            <dd className="font-semibold text-fg">
                              {method.bank.accountHolderName || "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-fg">Account / IBAN</dt>
                            <dd className="font-mono font-semibold text-fg">
                              {method.bank.accountNumber || method.bank.iban || "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-fg">SWIFT / BIC</dt>
                            <dd className="font-mono text-fg">
                              {method.bank.swiftBic || "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-fg">Bank Country</dt>
                            <dd className="text-fg">
                              {method.bank.bankCountry || "—"}
                            </dd>
                          </div>
                          {method.bank.routingCode && (
                            <div>
                              <dt className="text-muted-fg">Routing / Sort Code</dt>
                              <dd className="font-mono text-fg">
                                {method.bank.routingCode}
                              </dd>
                            </div>
                          )}
                          {method.bank.bankCity && (
                            <div>
                              <dt className="text-muted-fg">Bank City</dt>
                              <dd className="text-fg">{method.bank.bankCity}</dd>
                            </div>
                          )}
                          {method.bank.intermediarySwift && (
                            <div>
                              <dt className="text-muted-fg">Intermediary SWIFT</dt>
                              <dd className="font-mono text-fg">
                                {method.bank.intermediarySwift}
                              </dd>
                            </div>
                          )}
                          {method.bank.bankAddress && (
                            <div className="sm:col-span-2">
                              <dt className="text-muted-fg">Bank Branch Address</dt>
                              <dd className="text-fg">{method.bank.bankAddress}</dd>
                            </div>
                          )}
                        </dl>
                      ) : (
                        <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          <div>
                            <dt className="text-muted-fg">Recipient Name</dt>
                            <dd className="font-semibold text-fg">
                              {method.mobileMoney?.accountName || "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-fg">Phone Number</dt>
                            <dd className="font-mono font-semibold text-fg">
                              {method.mobileMoney?.fullPhoneNumber ||
                                `${method.mobileMoney?.phoneCode || ""} ${method.mobileMoney?.phoneNumber || ""}`.trim() ||
                                "—"}
                            </dd>
                          </div>
                        </dl>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Identity Document Preview */}
          <div className="rounded-control border border-line bg-surface p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-caption font-bold uppercase tracking-wider text-muted-fg">
                <FileText className="size-3.5" />
                Identity Document
                {docState.fileName ? ` · ${docState.fileName}` : ""}
              </h3>
              {(fallbackBlobUrl || docState.url) && (
                <a
                  href={fallbackBlobUrl || docState.url || "#"}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-caption font-semibold text-brand-strong hover:underline"
                >
                  Open Full Document
                  <ExternalLink className="size-3.5" />
                </a>
              )}
            </div>

            {docState.loading || retryingAuthFetch ? (
              <div className="flex items-center justify-center gap-2 rounded-control border border-line bg-surface-raised py-12 text-label text-muted-fg">
                <Loader className="size-4 animate-spin" />
                {retryingAuthFetch
                  ? "Authenticating document preview…"
                  : "Loading submitted identity document…"}
              </div>
            ) : docState.error ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-warning bg-surface-raised p-4 text-label">
                <span className="text-fg">{docState.error}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void loadDocument(request)}
                  leadingIcon={<RefreshCw className="size-3.5" />}
                >
                  Retry
                </Button>
              </div>
            ) : !docState.hasDocument || !docState.url ? (
              <p className="rounded-control border border-line bg-surface-raised p-4 text-label text-muted-fg">
                No identity document was attached to this record.
              </p>
            ) : docState.kind === "pdf" ? (
              <iframe
                src={fallbackBlobUrl || docState.url}
                title="Submitted identity document PDF"
                className="h-72 w-full rounded-control border border-line bg-surface-raised"
              />
            ) : docState.kind === "image" && !imageFailed ? (
              <div className="overflow-hidden rounded-control border border-line bg-surface-raised">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={fallbackBlobUrl || docState.url}
                  alt={`Identity document for ${request.creatorName}`}
                  onError={() => {
                    if (!fallbackBlobUrl && docState.url) {
                      setImageFailed(true);
                      void tryAuthenticatedDocumentFetch(docState.url);
                    } else {
                      setImageFailed(true);
                    }
                  }}
                  className="max-h-80 w-full object-contain"
                />
              </div>
            ) : (
              <div className="flex flex-col gap-3 rounded-control border border-line bg-surface-raised p-4 sm:flex-row sm:items-center sm:justify-between">
                <span className="text-label text-muted-fg">
                  {previewError ||
                    "Preview unavailable in browser. Use the link to inspect the uploaded file."}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void loadDocument(request)}
                    leadingIcon={<RefreshCw className="size-3.5" />}
                  >
                    Retry
                  </Button>
                  <a
                    href={docState.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-control border border-line bg-surface px-3 py-1.5 text-caption font-semibold text-fg hover:bg-surface-raised"
                  >
                    Open File
                    <ExternalLink className="size-3.5" />
                  </a>
                </div>
              </div>
            )}
          </div>

          {/* Rejection or Revocation Reason Input */}
          {isAlreadyVerified ? (
            <div className="rounded-control border border-danger/30 bg-danger-bg/40 p-4">
              <label
                htmlFor="verification-revocation-reason"
                className="mb-1.5 block text-caption font-semibold text-danger"
              >
                Revoke Verification Reason (required, sent to creator)
              </label>
              <textarea
                id="verification-revocation-reason"
                value={revocationReason}
                onChange={(e) => setRevocationReason(e.target.value)}
                placeholder="e.g. Submitted identity document expired or payout account mismatch detected."
                rows={3}
                disabled={busy}
                className="w-full rounded-control border border-line bg-surface p-3 text-label text-fg outline-none focus:border-focus"
              />
            </div>
          ) : (
            <div>
              <label
                htmlFor="verification-rejection-reason"
                className="mb-1.5 block text-caption font-semibold text-fg"
              >
                Rejection Reason (required if rejecting, sent to creator)
              </label>
              <textarea
                id="verification-rejection-reason"
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="e.g. Identity document image is blurry or account name does not match ID."
                rows={3}
                disabled={busy}
                className="w-full rounded-control border border-line bg-surface p-3 text-label text-fg outline-none focus:border-focus"
              />
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
