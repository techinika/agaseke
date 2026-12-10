import type { EmailService } from "../types";
import { resolveAdminRecipient } from "./adminRecipient";
import { escapeHtml } from "./sanitize";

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
    const handle = data.creatorHandle ? escapeHtml(String(data.creatorHandle)) : "";
    const creatorEmail = data.email ? escapeHtml(String(data.email)) : "";
    const phone = data.phoneNumber ? escapeHtml(String(data.phoneNumber)) : "";
    const safeCreatorOrAccount = escapeHtml(
      String(data.creatorName || data.accountName || "Creator"),
    );
    const safeAccountName = escapeHtml(String(data.accountName || ""));
    const safeBankName = escapeHtml(String(data.bankName || ""));
    const safeAccountNumber = escapeHtml(String(data.accountNumber || ""));
    const safeCountry = escapeHtml(String(data.country || ""));
    const safePayoutCurrency = data.payoutCurrency
      ? escapeHtml(String(data.payoutCurrency).toUpperCase())
      : "";
    const safePreference = escapeHtml(String(data.payoutPreference || ""));
    const safeSwift = data.swiftCode ? escapeHtml(String(data.swiftCode)) : "";
    const methodsCount = Number(data.payoutMethodsCount || 0);

    return {
      headerColor: "#f59e0b",
      headerTitle: "Verification Request",
      title: `New verification request from ${safeCreatorOrAccount}`,
      body: `<table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;">Account Name</td><td style="padding:6px 0;font-weight:600;">${safeAccountName}</td></tr>
               ${handle ? `<tr><td style="padding:6px 0;color:#888;">Handle</td><td style="padding:6px 0;">@${handle}</td></tr>` : ""}
               ${creatorEmail ? `<tr><td style="padding:6px 0;color:#888;">Email</td><td style="padding:6px 0;">${creatorEmail}</td></tr>` : ""}
               ${phone ? `<tr><td style="padding:6px 0;color:#888;">Phone</td><td style="padding:6px 0;">${phone}</td></tr>` : ""}
               <tr><td style="padding:6px 0;color:#888;">Bank / Provider</td><td style="padding:6px 0;">${safeBankName}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Account</td><td style="padding:6px 0;">${safeAccountNumber}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Country</td><td style="padding:6px 0;">${safeCountry}</td></tr>
               ${safePayoutCurrency ? `<tr><td style="padding:6px 0;color:#888;">Payout Currency</td><td style="padding:6px 0;font-weight:600;">${safePayoutCurrency}</td></tr>` : ""}
               <tr><td style="padding:6px 0;color:#888;">Preferred Payout Method</td><td style="padding:6px 0;text-transform:capitalize;">${safePreference}${methodsCount > 1 ? ` (${methodsCount} options submitted)` : ""}</td></tr>
               ${safeSwift ? `<tr><td style="padding:6px 0;color:#888;">SWIFT</td><td style="padding:6px 0;">${safeSwift}</td></tr>` : ""}
             </table>`,
      ctaText: "Review in Admin",
      ctaUrl: `${data.appUrl}/admin`,
    };
  },
};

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
