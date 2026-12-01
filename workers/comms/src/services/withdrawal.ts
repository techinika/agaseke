import type { EmailService } from "../types";
import { resolveAdminRecipient } from "./adminRecipient";
import { escapeHtml } from "./sanitize";

export const withdrawalRequest: EmailService = {
  purpose: "withdrawal_request",
  async resolveRecipients(data, env) {
    return { to: resolveAdminRecipient(data, env) };
  },
  buildSubject(data) {
    return `New Withdrawal Request: ${String(data.creatorName || "Creator")}`;
  },
  async buildTemplateData(data) {
    const safeName = escapeHtml(String(data.creatorName || "Creator"));
    const safeEmail = escapeHtml(String(data.creatorEmail || ""));
    const safeAmount = escapeHtml(String(data.amount ?? ""));
    const safeCurrency = escapeHtml(String(data.currency || ""));
    const safeMethod = escapeHtml(String(data.method || ""));
    const safeAccount = escapeHtml(String(data.accountNumber || ""));
    return {
      headerColor: "#f59e0b",
      headerTitle: "Withdrawal Request",
      title: `New withdrawal request from ${safeName}`,
      body: `<table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;">Creator</td><td style="padding:6px 0;font-weight:600;">${safeName}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Email</td><td style="padding:6px 0;">${safeEmail}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Amount</td><td style="padding:6px 0;">${safeAmount} ${safeCurrency}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Method</td><td style="padding:6px 0;">${safeMethod}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Account</td><td style="padding:6px 0;">${safeAccount}</td></tr>
             </table>`,
      ctaText: "Review in Admin",
      ctaUrl: `${data.appUrl}/admin/payouts`,
    };
  },
};
