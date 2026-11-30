import type { EmailService } from "../types";
import { buildCreatorSenderAddress } from "../ses";
import { fetchCreatorBranding, fetchProfileContact } from "./helpers";
import { escapeHtml, plainTextToEmailHtml, sanitizeEmailUrl } from "./sanitize";

export const supportReceived: EmailService = {
  purpose: "support_received",
  async resolveRecipients(data) {
    return { to: data.creatorEmail as string };
  },
  buildSubject(data) {
    return `You just received ${data.amount as string} on Agaseke!`;
  },
  async buildTemplateData(data) {
    return {
      headerColor: "#059669",
      headerTitle: "Support Received",
      title: `You received ${data.amount as string} from ${data.supporterName as string}!`,
      body: `<p style="font-size:24px;font-weight:700;text-align:center;color:#059669;padding:16px 0;">
               ${data.amount as string}
             </p>
             <p><strong>From:</strong> ${data.supporterName as string}</p>
             ${data.message ? `<div style="background:#f8f9fa;padding:12px 16px;border-radius:4px;margin:8px 0;"><p style="margin:0;font-style:italic;">"${data.message as string}"</p></div>` : ""}`,
      ctaText: "View Supporters",
      ctaUrl: `${data.appUrl}/creator/supporters`,
    };
  },
};

export const supportThankYou: EmailService = {
  purpose: "support_thank_you",
  async resolveRecipients(data, env) {
    const directEmail =
      typeof data.supporterEmail === "string" ? data.supporterEmail.trim() : "";
    let email = directEmail;
    let displayName =
      typeof data.supporterName === "string" ? data.supporterName.trim() : "";

    const supporterId =
      typeof data.supporterId === "string" ? data.supporterId.trim() : "";
    if ((!email || !displayName) && supporterId && supporterId !== "anonymous") {
      const contact = await fetchProfileContact(supporterId, env);
      if (!email && contact.email) email = contact.email;
      if (!displayName && contact.displayName) displayName = contact.displayName;
    }

    if (!email) return { to: [] };
    return {
      to: email,
      recipientMeta: {
        [email]: {
          name: displayName || email.split("@")[0] || "there",
        },
      },
    };
  },
  async resolveSender(data, env) {
    const handle = String(data.creatorHandle || data.creatorId || "").trim();
    const branding = await fetchCreatorBranding(handle, env, data);
    return buildCreatorSenderAddress({
      displayName: branding.brandName,
      handle,
      domain: "comms.agaseke.me",
    });
  },
  buildSubject(data) {
    const brandName = String(
      data.emailBrandName || data.creatorName || data.creatorHandle || "Creator",
    ).trim();
    return `Thank you for supporting ${brandName}!`;
  },
  async buildTemplateData(data, env) {
    const handle = String(data.creatorHandle || data.creatorId || "").trim();
    const branding = await fetchCreatorBranding(handle, env, data);
    const safeBrand = escapeHtml(branding.brandName);
    const safeAmount = escapeHtml(String(data.amount || "").trim());
    const supporterName = String(data.supporterName || "[NAME]").trim() || "[NAME]";
    const defaultMessage = `Hi ${supporterName},\n\nThank you so much for your support! It means a lot and helps keep this work going.`;
    const rawCustom = branding.supportThankYouMessage || defaultMessage;
    const bodyHtml = plainTextToEmailHtml(rawCustom);
    const appUrl = String(data.appUrl || env?.APP_URL || "https://agaseke.me").replace(/\/$/, "");
    const rawCreatorUrl = handle ? `${appUrl}/${handle}` : appUrl;
    const safeCreatorUrl = sanitizeEmailUrl(rawCreatorUrl) || appUrl;

    return {
      headerColor: "#ea580c",
      headerTitle: safeBrand,
      whiteLabel: true,
      brandName: branding.brandName,
      brandLogoUrl: branding.brandLogoUrl,
      title: `Thank you from ${safeBrand}`,
      body: `${bodyHtml}
             ${
               safeAmount
                 ? `<div style="margin:18px 0 6px;padding:14px 16px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;text-align:center;">
                      <p style="margin:0 0 4px;color:#6b7280;font-size:12px;text-transform:uppercase;letter-spacing:0.05em;">Support Received</p>
                      <p style="margin:0;color:#111827;font-size:18px;font-weight:700;">${safeAmount}</p>
                    </div>`
                 : ""
             }`,
      ctaText: `Visit ${safeBrand}`,
      ctaUrl: safeCreatorUrl,
      footerNote: `From ${safeBrand} — thank you for your support.`,
    };
  },
};
