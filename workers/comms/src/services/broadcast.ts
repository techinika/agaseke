import type { EmailService, EmailTemplateData } from "../types";
import {
  escapeHtml,
  plainTextToEmailHtml,
  sanitizeEmailHtml,
  sanitizeEmailUrl,
} from "./sanitize";

export const broadcast: EmailService = {
  purpose: "broadcast",
  async resolveRecipients(data) {
    const recipients = (Array.isArray(data.recipients) ? data.recipients : []) as Array<{
      email: string;
      name?: string;
      handle?: string;
    }>;
    const emails = recipients.map((r) => r.email).filter(Boolean);
    const recipientMeta: Record<string, { name?: string; handle?: string }> = {};
    for (const r of recipients) {
      if (r.email) {
        recipientMeta[r.email] = { name: r.name, handle: r.handle };
      }
    }
    return { to: emails, recipientMeta };
  },
  buildSubject(data) {
    return typeof data.subject === "string" ? data.subject : "";
  },
  async buildTemplateData(data): Promise<EmailTemplateData> {
    const rawSubject = typeof data.subject === "string" ? data.subject : "";
    const rawHtml = typeof data.htmlMessage === "string" ? data.htmlMessage : "";
    const rawText = typeof data.message === "string" ? data.message : "";
    const rawSenderName =
      typeof data.senderName === "string" ? data.senderName.trim() : "";

    const bodyHtml = rawHtml.trim()
      ? sanitizeEmailHtml(rawHtml)
      : plainTextToEmailHtml(rawText);

    const safeCtaUrl = sanitizeEmailUrl(data.ctaUrl);
    const rawCtaText =
      typeof data.ctaText === "string" ? data.ctaText.trim().slice(0, 80) : "";

    const safeSenderName = rawSenderName ? escapeHtml(rawSenderName) : "";

    return {
      headerColor: "#ea580c",
      headerTitle: safeSenderName || "Agaseke Update",
      title: escapeHtml(rawSubject),
      body: `<div class="agaseke-broadcast-body">${bodyHtml}</div>`,
      ...(safeCtaUrl && rawCtaText
        ? { ctaText: escapeHtml(rawCtaText), ctaUrl: safeCtaUrl }
        : {}),
      footerNote: safeSenderName
        ? `You received this update because you support ${safeSenderName} on Agaseke.`
        : `You received this because you're part of the Agaseke community.`,
    };
  },
};
