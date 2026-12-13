/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import React, { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { sendCommsEmail } from "@/lib/commsService";
import {
  fetchBroadcastRecipients,
  subscribeToAdminBroadcasts,
} from "@/lib/adminCommsService";
import {
  hasMeaningfulEmailContent,
  htmlToPlainText,
  sanitizeEmailHtml,
  sanitizeEmailUrl,
} from "@/lib/emailSanitizer";
import { RichEmailComposer } from "@/components/parts/comms/RichEmailComposer";
import { useAuth } from "@/auth/AuthContext";
import {
  Send,
  Users,
  UserCheck,
  ShieldCheck,
  Loader,
  ShieldAlert,
  History,
  Eye,
  Info,
  X,
  Link2,
} from "lucide-react";
import { toast } from "sonner";

export default function AdminComms({ embedded = false }: { embedded?: boolean } = {}) {
  const { user, creator } = useAuth();
  const [target, setTarget] = useState<"all" | "creators" | "verified" | "not-verified">(
    "all",
  );
  const [subject, setSubject] = useState("");
  const [htmlMessage, setHtmlMessage] = useState("");
  const [ctaText, setCtaText] = useState("");
  const [ctaUrl, setCtaUrl] = useState("");
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState<any[]>([]);
  const [preview, setPreview] = useState<any>(null);

  useEffect(() => {
    const unsubscribe = subscribeToAdminBroadcasts(setHistory);
    return () => unsubscribe();
  }, []);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subject.trim() || !hasMeaningfulEmailContent(htmlMessage)) {
      return toast.error("Please enter a subject and message");
    }

    const trimmedCtaText = ctaText.trim();
    const trimmedCtaUrl = ctaUrl.trim();
    if ((trimmedCtaText && !trimmedCtaUrl) || (!trimmedCtaText && trimmedCtaUrl)) {
      return toast.error("Provide both a button label and a URL, or leave both blank.");
    }
    const safeCtaUrl = trimmedCtaUrl ? sanitizeEmailUrl(trimmedCtaUrl) : "";
    if (trimmedCtaUrl && !safeCtaUrl) {
      return toast.error("Button link must start with https:// or http://");
    }

    setSending(true);
    try {
      const recipients = await fetchBroadcastRecipients(target);
      const recipientIds = recipients.map((r) => r.uid);

      if (recipients.length === 0) {
        setSending(false);
        return toast.error("No recipients found in this category.");
      }

      const cleanHtml = sanitizeEmailHtml(htmlMessage);
      const plainText = htmlToPlainText(cleanHtml);

      const res = await sendCommsEmail("broadcast", {
        recipients,
        recipientIds,
        subject: subject.trim(),
        message: plainText,
        htmlMessage: cleanHtml,
        ...(trimmedCtaText && safeCtaUrl
          ? { ctaText: trimmedCtaText, ctaUrl: safeCtaUrl }
          : {}),
        targetLabel: target.toUpperCase(),
      });

      if (res.success) {
        try {
          const token = user ? await user.getIdToken() : "";
          if (token) {
            await fetch("/api/admin/broadcasts", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                subject: subject.trim(),
                message: plainText,
                htmlMessage: cleanHtml,
                ctaText: trimmedCtaText,
                ctaUrl: safeCtaUrl,
                targetLabel: target.toUpperCase(),
                sentCount: recipients.length,
                status: "success",
              }),
            });
          }
        } catch (archiveErr) {
          console.error("Archive log error:", archiveErr);
        }

        toast.success(
          res.queued
            ? `Broadcast queued for ${recipients.length} users.`
            : `Broadcast sent to ${recipients.length} users.`,
        );
        setSubject("");
        setHtmlMessage("");
        setCtaText("");
        setCtaUrl("");
      } else {
        throw new Error("Failed to send");
      }
    } catch (error) {
      console.error(error);
      toast.error("Error launching broadcast.");
    } finally {
      setSending(false);
    }
  };

  const renderArchiveHtml = (item: any) => {
    const raw =
      typeof item?.htmlMessage === "string" && item.htmlMessage.trim()
        ? sanitizeEmailHtml(item.htmlMessage)
        : "";
    if (!raw) return null;
    if (typeof window === "undefined") return raw;
    return DOMPurify.sanitize(raw, { ADD_ATTR: ["target", "rel", "style"] });
  };

  const content = (
    <>
      {!embedded ? (
        <div className="mb-8 flex flex-col justify-between gap-4 border-b border-line pb-6 md:flex-row md:items-end">
          <div>
            <p className="text-caption font-semibold text-brand-strong">Communication</p>
            <h1 className="mt-1 text-heading font-black tracking-tight text-fg">
              Broadcast announcements
            </h1>
            <p className="mt-1 text-label text-muted-fg">
              Draft rich-text platform emails with links, images, and action buttons.
            </p>
          </div>

          <div className="flex items-center gap-2 rounded-control border border-line bg-surface px-3.5 py-2.5 text-caption text-muted-fg">
            <Info size={16} className="shrink-0 text-info" aria-hidden="true" />
            <span>Use [NAME] or [HANDLE] to personalize emails.</span>
          </div>
        </div>
      ) : (
        <div className="mb-6 flex items-center justify-between gap-4">
          <p className="text-label text-muted-fg">
            Draft rich-text platform emails with links, images, and action buttons.
          </p>
          <div className="hidden items-center gap-2 rounded-control border border-line bg-surface px-3.5 py-2 text-caption text-muted-fg sm:flex">
            <Info size={16} className="shrink-0 text-info" aria-hidden="true" />
            <span>Use [NAME] or [HANDLE] to personalize emails.</span>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <form
            onSubmit={handleSend}
            className="space-y-6 rounded-card border border-line bg-surface p-6 sm:p-8"
          >
            <div>
              <label className="mb-3 block text-caption font-semibold text-muted-fg">
                1. Target audience
              </label>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {[
                  { id: "all", label: "All Users", icon: <Users size={16} /> },
                  { id: "creators", label: "Creators", icon: <UserCheck size={16} /> },
                  { id: "verified", label: "Verified", icon: <ShieldCheck size={16} /> },
                  { id: "not-verified", label: "Unverified", icon: <ShieldAlert size={16} /> },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTarget(item.id as any)}
                    className={`flex min-h-11 flex-col items-center justify-center gap-1.5 rounded-control border p-3 text-caption font-semibold transition-colors ${
                      target === item.id
                        ? "border-brand-strong bg-brand-soft text-brand-strong"
                        : "border-line bg-surface-raised text-muted-fg hover:text-fg"
                    }`}
                  >
                    {item.icon}
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <label className="mb-1.5 block text-caption font-semibold text-muted-fg">
                  2. Subject
                </label>
                <input
                  type="text"
                  required
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="e.g. Updates for [NAME]"
                  className="w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-label text-fg outline-none focus:border-focus"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-caption font-semibold text-muted-fg">
                  3. Message (rich text, links & inline images)
                </label>
                <RichEmailComposer
                  value={htmlMessage}
                  onChange={setHtmlMessage}
                  subject={subject}
                  senderHeader="Agaseke Update"
                  ctaText={ctaText}
                  ctaUrl={ctaUrl}
                  ownerHandle={creator?.handle || user?.uid || "agaseke-platform"}
                  showHandleToken
                  disabled={sending}
                  onUploadingChange={setUploadingMedia}
                  placeholder="Hello [NAME], here is the latest update for @[HANDLE]..."
                />
              </div>

              <div className="rounded-control border border-line bg-surface-sunken p-4">
                <div className="mb-3 flex items-center gap-2 text-caption font-semibold text-muted-fg">
                  <Link2 size={14} className="text-brand-strong" aria-hidden="true" />
                  <span>Optional footer button (CTA)</span>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    type="text"
                    value={ctaText}
                    onChange={(e) => setCtaText(e.target.value)}
                    placeholder="Button label (e.g. Open Dashboard)"
                    maxLength={80}
                    className="w-full rounded-control border border-line bg-surface px-3 py-2 text-label text-fg outline-none focus:border-focus"
                  />
                  <input
                    type="url"
                    value={ctaUrl}
                    onChange={(e) => setCtaUrl(e.target.value)}
                    placeholder="https://agaseke.me/creator"
                    className="w-full rounded-control border border-line bg-surface px-3 py-2 text-label text-fg outline-none focus:border-focus"
                  />
                </div>
              </div>
            </div>

            <button
              disabled={sending || uploadingMedia}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-control bg-brand-strong px-5 py-3 text-label font-semibold text-on-brand transition-colors hover:bg-brand-hover disabled:opacity-50"
            >
              {sending ? <Loader className="size-4 animate-spin" /> : <Send size={16} />}
              {sending ? "Sending broadcast..." : "Send broadcast"}
            </button>
          </form>
        </div>

        <div className="space-y-4 lg:col-span-4">
          <div className="flex items-center gap-2 px-1 text-fg">
            <History size={16} className="text-brand-strong" aria-hidden="true" />
            <h2 className="text-body font-bold">Recent broadcasts</h2>
          </div>

          <div className="max-h-[760px] space-y-3 overflow-y-auto">
            {history.length === 0 ? (
              <div className="rounded-card border border-line bg-surface p-8 text-center">
                <p className="text-label text-muted-fg">No broadcasts sent yet.</p>
              </div>
            ) : (
              history.map((log) => (
                <div
                  key={log.id}
                  className="rounded-card border border-line bg-surface p-4"
                >
                  <div className="mb-2 flex items-center justify-between gap-2 text-caption">
                    <span
                      className={`font-semibold ${
                        log.status === "success" ? "text-success" : "text-danger"
                      }`}
                    >
                      {log.targetLabel || "GENERAL"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPreview(log)}
                      aria-label="Preview broadcast"
                      className="rounded p-1 text-muted-fg transition-colors hover:bg-surface-raised hover:text-fg"
                    >
                      <Eye size={16} />
                    </button>
                  </div>
                  <h3 className="truncate text-label font-bold text-fg">{log.subject}</h3>
                  <div className="mt-3 flex items-center justify-between border-t border-line pt-2.5 text-caption tabular-nums text-muted-fg">
                    <span>
                      {log.sentAt?.toDate
                        ? log.sentAt.toDate().toLocaleDateString("en-GB")
                        : "Just now"}
                    </span>
                    <span className="font-semibold text-fg">{log.sentCount} users</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-6">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-card border border-line bg-surface p-6 shadow-sheet">
            <div className="mb-6 flex items-center justify-between gap-4 border-b border-line pb-4">
              <div>
                <h2 className="text-title font-bold text-fg">Broadcast archive</h2>
                <p className="mt-0.5 text-caption tabular-nums text-muted-fg">
                  Sent to {preview.sentCount} recipients
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreview(null)}
                aria-label="Close preview"
                className="flex size-10 items-center justify-center rounded-control border border-line bg-surface-raised text-muted-fg transition-colors hover:text-fg"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto">
              <div className="rounded-control border border-line bg-surface-raised p-4">
                <p className="mb-1 text-caption font-semibold text-muted-fg">Subject</p>
                <p className="font-bold text-fg">{preview.subject}</p>
              </div>

              <div className="rounded-control border border-line bg-surface p-5">
                <p className="mb-2 text-caption font-semibold text-muted-fg">Message</p>
                {renderArchiveHtml(preview) ? (
                  <div
                    className="email-preview-body text-label leading-relaxed text-fg"
                    dangerouslySetInnerHTML={{
                      __html: renderArchiveHtml(preview) || "",
                    }}
                  />
                ) : (
                  <div className="whitespace-pre-wrap text-label leading-relaxed text-fg">
                    {preview.message}
                  </div>
                )}

                {preview.ctaText && preview.ctaUrl && (
                  <div className="mt-5 border-t border-line pt-4 text-center">
                    <span className="inline-block rounded-control bg-brand-strong px-5 py-2 text-caption font-semibold text-on-brand">
                      {preview.ctaText}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );

  if (embedded) return content;

  return (
    <div className="min-h-screen bg-canvas pb-20 text-fg">
      <div className="mx-auto max-w-7xl px-4 pt-8 sm:px-6 lg:px-8">{content}</div>
    </div>
  );
}
