import type { EmailService, Env } from "../types";
import { fetchCreatorEmail } from "./helpers";
import { escapeHtml } from "./sanitize";

export const messageNew: EmailService = {
  purpose: "message_new",
  async resolveRecipients(data, env) {
    const trustedInternal = data.__trustedInternal === true;
    const creatorId = typeof data.creatorId === "string" ? data.creatorId.trim() : "";
    const creatorHandle = typeof data.creatorHandle === "string" ? data.creatorHandle.trim() : "";
    if (creatorId || creatorHandle) {
      const resolved = await fetchCreatorEmail(creatorId, env || (data.env as Env), creatorHandle || undefined);
      if (resolved) return { to: resolved };
    }
    return { to: trustedInternal ? (data.creatorEmail as string) : "" };
  },
  buildSubject(data) {
    return `New message from ${String(data.supporterName || "a supporter")} on Agaseke`;
  },
  async buildTemplateData(data) {
    const rawMessage = typeof data.message === "string" ? data.message : "";
    const safePreview = escapeHtml(rawMessage.slice(0, 200));
    const safeSupporter = escapeHtml(String(data.supporterName || "A supporter"));
    return {
      headerColor: "#2563eb",
      headerTitle: "New Message",
      title: `${safeSupporter} sent you a message`,
      body: `<div style="background:#f8f9fa;border-left:3px solid #2563eb;padding:12px 16px;margin:8px 0;border-radius:4px;">
               <p style="margin:0;color:#555;font-style:italic;">&ldquo;${safePreview}${rawMessage.length > 200 ? "..." : ""}&rdquo;</p>
             </div>`,
      ctaText: "Reply to Message",
      ctaUrl: `${data.appUrl}/creator/supporters?tab=messages`,
    };
  },
};

export const messageDigest: EmailService = {
  purpose: "message_digest",
  async resolveRecipients(data) {
    return { to: data.creatorEmail as string };
  },
  buildSubject(data) {
    return `Reminder: ${String(data.unreadCount ?? "")} unread message(s) from ${String(data.supporterName || "a supporter")}`;
  },
  async buildTemplateData(data) {
    const safeCount = escapeHtml(String(data.unreadCount ?? ""));
    const safeSupporter = escapeHtml(String(data.supporterName || "a supporter"));
    return {
      headerColor: "#8b5cf6",
      headerTitle: "Message Digest",
      title: `You have ${safeCount} unread message(s) from ${safeSupporter}`,
      body: `<p>You haven't read their latest message yet. Head to your inbox to reply.</p>`,
      ctaText: "View Messages",
      ctaUrl: `${data.appUrl}/creator/supporters?tab=messages`,
    };
  },
};
