import type { EmailService, EmailTemplateData } from "../types";
import { resolveAdminRecipient } from "./adminRecipient";
import { escapeHtml, plainTextToEmailHtml } from "./sanitize";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const testEmail: EmailService = {
  purpose: "test_email",
  async resolveRecipients(data, env) {
    const requested =
      typeof data.to === "string"
        ? data.to.trim()
        : Array.isArray(data.to) && typeof data.to[0] === "string"
          ? data.to[0].trim()
          : "";
    const recipient = requested || resolveAdminRecipient(data, env);

    if (!EMAIL_PATTERN.test(recipient)) {
      throw new Error(`Invalid test recipient email address: "${recipient || "empty"}"`);
    }

    const triggeredBy =
      typeof data.triggeredBy === "string" && data.triggeredBy.trim()
        ? data.triggeredBy.trim()
        : "Admin";

    return {
      to: recipient,
      recipientMeta: {
        [recipient]: { name: triggeredBy.includes("@") ? triggeredBy.split("@")[0] : triggeredBy },
      },
    };
  },
  buildSubject(data) {
    const customSubject =
      typeof data.subject === "string" ? data.subject.trim().slice(0, 140) : "";
    return customSubject || "Agaseke Comms & SES Test Email";
  },
  async buildTemplateData(data, env): Promise<EmailTemplateData> {
    const customNote =
      typeof data.message === "string" ? data.message.trim().slice(0, 2000) : "";
    const triggeredBy =
      typeof data.triggeredBy === "string" && data.triggeredBy.trim()
        ? data.triggeredBy.trim()
        : "Admin";
    const recipient =
      typeof data.to === "string" && data.to.trim()
        ? data.to.trim()
        : resolveAdminRecipient(data, env);

    const fromEmail = (env.FROM_EMAIL || "").trim() || "(FROM_EMAIL not set)";
    const fromName = (env.FROM_NAME || "").trim() || "Agaseke";
    const region = (env.AWS_REGION || "eu-north-1").trim();
    const sentAt = new Date().toISOString();

    const noteHtml = customNote
      ? `<div style="margin: 16px 0; padding: 14px 16px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0;">
           <p style="margin: 0 0 6px; font-size: 12px; font-weight: 600; color: #475569; text-transform: uppercase;">Admin note</p>
           <div style="color: #0f172a; font-size: 14px;">${plainTextToEmailHtml(customNote)}</div>
         </div>`
      : "";

    return {
      headerColor: "#0f766e",
      headerTitle: "Agaseke Email Diagnostics",
      title: "Comms Worker Test Delivery",
      body: `<p>This is a live test email dispatched synchronously through the <strong>agaseke-comms</strong> Cloudflare Worker via Amazon SES.</p>
             ${noteHtml}
             <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top: 16px; border-collapse: collapse; font-size: 13px; color: #334155;">
               <tr>
                 <td style="padding: 8px 0; border-bottom: 1px solid #e2e8f0; font-weight: 600;">Sender</td>
                 <td style="padding: 8px 0; border-bottom: 1px solid #e2e8f0; text-align: right;">${escapeHtml(`${fromName} <${fromEmail}>`)}</td>
               </tr>
               <tr>
                 <td style="padding: 8px 0; border-bottom: 1px solid #e2e8f0; font-weight: 600;">Recipient</td>
                 <td style="padding: 8px 0; border-bottom: 1px solid #e2e8f0; text-align: right;">${escapeHtml(recipient)}</td>
               </tr>
               <tr>
                 <td style="padding: 8px 0; border-bottom: 1px solid #e2e8f0; font-weight: 600;">AWS Region</td>
                 <td style="padding: 8px 0; border-bottom: 1px solid #e2e8f0; text-align: right;">${escapeHtml(region)}</td>
               </tr>
               <tr>
                 <td style="padding: 8px 0; border-bottom: 1px solid #e2e8f0; font-weight: 600;">Triggered By</td>
                 <td style="padding: 8px 0; border-bottom: 1px solid #e2e8f0; text-align: right;">${escapeHtml(triggeredBy)}</td>
               </tr>
               <tr>
                 <td style="padding: 8px 0; font-weight: 600;">Sent At (UTC)</td>
                 <td style="padding: 8px 0; text-align: right;">${escapeHtml(sentAt)}</td>
               </tr>
             </table>`,
      ctaText: "Open Admin Config",
      ctaUrl: `${env.APP_URL || "https://agaseke.me"}/admin/config?tab=email`,
      footerNote: "Agaseke Platform Diagnostics · No action required.",
    };
  },
};
