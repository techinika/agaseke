import type { EmailService } from "../types";
import { resolveAdminRecipient } from "./adminRecipient";

export const verificationRequest: EmailService = {
  purpose: "verification_request",
  async resolveRecipients(data, env) {
    return { to: resolveAdminRecipient(data, env) };
  },
  buildSubject(data) {
    const label =
      (data.creatorName as string) || (data.accountName as string) || "Creator";
    return `New KYC Verification Request: ${label}`;
  },
  async buildTemplateData(data) {
    const handle = data.creatorHandle as string | undefined;
    const creatorEmail = data.email as string | undefined;
    const phone = data.phoneNumber as string | undefined;
    return {
      headerColor: "#f59e0b",
      headerTitle: "Verification Request",
      title: `New verification request from ${(data.creatorName as string) || (data.accountName as string)}`,
      body: `<table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;">Account Name</td><td style="padding:6px 0;font-weight:600;">${data.accountName as string}</td></tr>
               ${handle ? `<tr><td style="padding:6px 0;color:#888;">Handle</td><td style="padding:6px 0;">@${handle}</td></tr>` : ""}
               ${creatorEmail ? `<tr><td style="padding:6px 0;color:#888;">Email</td><td style="padding:6px 0;">${creatorEmail}</td></tr>` : ""}
               ${phone ? `<tr><td style="padding:6px 0;color:#888;">Phone</td><td style="padding:6px 0;">${phone}</td></tr>` : ""}
               <tr><td style="padding:6px 0;color:#888;">Bank / Provider</td><td style="padding:6px 0;">${data.bankName as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Account</td><td style="padding:6px 0;">${data.accountNumber as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Country</td><td style="padding:6px 0;">${data.country as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Payout Preference</td><td style="padding:6px 0;text-transform:capitalize;">${data.payoutPreference as string}</td></tr>
               ${data.swiftCode ? `<tr><td style="padding:6px 0;color:#888;">SWIFT</td><td style="padding:6px 0;">${data.swiftCode as string}</td></tr>` : ""}
             </table>`,
      ctaText: "Review in Admin",
      ctaUrl: `${data.appUrl}/admin`,
    };
  },
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const verificationFeedback: EmailService = {
  purpose: "verification_feedback",
  async resolveRecipients(data) {
    return { to: data.email as string };
  },
  buildSubject(data) {
    if (data.approved) return "Agaseke Verification Successful";
    if (data.revoked) return "Action Required: Agaseke Verification Revoked";
    return "Action Required: Agaseke Verification Update";
  },
  async buildTemplateData(data) {
    const approved = Boolean(data.approved);
    const revoked = Boolean(data.revoked);
    const reasonText = typeof data.reason === "string" ? data.reason.trim() : "";
    const safeReason = reasonText ? escapeHtml(reasonText) : "";

    return {
      headerColor: approved ? "#059669" : "#dc2626",
      headerTitle: approved
        ? "Verified"
        : revoked
          ? "Verification Revoked"
          : "Verification Update",
      title: approved
        ? "Your verification was successful!"
        : revoked
          ? "Your creator verification has been revoked"
          : "Your verification needs attention",
      body: approved
        ? `<p>Congratulations! Your identity has been verified. You can now receive payouts on Agaseke.</p>`
        : revoked
          ? `<p>Your creator verification status has been revoked by an administrator.</p>
             ${safeReason ? `<p><strong>Reason:</strong><br>${safeReason}</p>` : ""}
             <p>You can update your verification details and submit a new verification request from your creator settings.</p>`
          : `<p>Unfortunately, your verification was not approved.</p>
             ${safeReason ? `<p><strong>Reason:</strong><br>${safeReason}</p>` : ""}
             <p>Please submit a new verification request with corrected information.</p>`,
      ctaText: approved ? "Go to Dashboard" : "Re-submit Verification",
      ctaUrl: approved
        ? `${data.appUrl}/creator`
        : `${data.appUrl}/creator/settings?tab=verification`,
    };
  },
};
