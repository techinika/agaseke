import type { EmailService, EmailTemplateData } from "../types";
import { buildCreatorSenderAddress } from "../ses";
import { fetchCreatorBranding } from "./helpers";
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
  async resolveSender(data, env) {
    const handle = typeof data.creatorHandle === "string" ? data.creatorHandle.trim() : "";
    if (!handle) return undefined;
    const branding = await fetchCreatorBranding(handle, env, data);
    return buildCreatorSenderAddress({
      displayName: branding.brandName,
      handle,
      domain: "comms.agaseke.me",
    });
  },
  buildSubject(data) {
    return typeof data.subject === "string" ? data.subject : "";
  },
  async buildTemplateData(data, env): Promise<EmailTemplateData> {
    const rawSubject = typeof data.subject === "string" ? data.subject : "";
    const rawHtml = typeof data.htmlMessage === "string" ? data.htmlMessage : "";
    const rawText = typeof data.message === "string" ? data.message : "";
    const rawSenderName =
      typeof data.senderName === "string" ? data.senderName.trim() : "";
    const creatorHandle =
      typeof data.creatorHandle === "string" ? data.creatorHandle.trim() : "";

    const bodyHtml = rawHtml.trim()
      ? sanitizeEmailHtml(rawHtml)
      : plainTextToEmailHtml(rawText);

    const safeCtaUrl = sanitizeEmailUrl(data.ctaUrl);
    const rawCtaText =
      typeof data.ctaText === "string" ? data.ctaText.trim().slice(0, 80) : "";

    if (creatorHandle) {
      const branding = await fetchCreatorBranding(creatorHandle, env, data);
      const safeBrandName = escapeHtml(branding.brandName);
      return {
        headerColor: "#ea580c",
        headerTitle: safeBrandName,
        whiteLabel: true,
        brandName: branding.brandName,
        brandLogoUrl: branding.brandLogoUrl,
        title: escapeHtml(rawSubject),
        body: `<div class="agaseke-broadcast-body">${bodyHtml}</div>`,
        ...(safeCtaUrl && rawCtaText
          ? { ctaText: escapeHtml(rawCtaText), ctaUrl: safeCtaUrl }
          : {}),
        footerNote: `From ${safeBrandName} · You are receiving this email because you supported ${safeBrandName}.`,
      };
    }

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
        ? `You are receiving this email because you supported ${safeSenderName} on Agaseke.`
        : `You received this because you're part of the Agaseke community.`,
    };
  },
};
