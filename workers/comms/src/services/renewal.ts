import type { EmailService } from "../types";
import { escapeHtml } from "./sanitize";

export const subscriptionRenewalReminder: EmailService = {
  purpose: "subscription_renewal_reminder",
  async resolveRecipients(data) {
    return { to: data.userEmail as string };
  },
  buildSubject(data) {
    const tierName = (data.tierName as string) || "community";
    if (data.status === "expired") {
      return `Your ${tierName} subscription has ended — renew to keep your benefits`;
    }
    return `Your ${tierName} subscription is due for renewal`;
  },
  async buildTemplateData(data) {
    const rawTierName = (data.tierName as string) || "Community";
    const safeTierName = escapeHtml(rawTierName);
    const safeAmount = escapeHtml(String(data.amount ?? ""));
    const currency = data.currency as string;
    if (!currency) {
      throw new Error("Renewal reminder missing currency");
    }
    const safeCurrency = escapeHtml(String(currency));
    const interval = (data.interval as string) === "yearly" ? "year" : "month";
    const safeExpiresAt = escapeHtml((data.expiresAt as string) || "soon");
    const safeCreatorName = escapeHtml((data.creatorHandle as string) || "the creator");
    const autoRenew = !!data.autoRenew;
    const subscriptionId = String(data.subscriptionId || "").trim();
    const renewalUrl = `${data.appUrl}/community/manage/${encodeURIComponent(subscriptionId)}`;

    const body =
      data.status === "expired"
        ? `<p>Your <strong>${safeTierName}</strong> membership with ${safeCreatorName} has ended.</p>
           <p>You've lost access to member-only benefits and the community. Renew your <strong>${safeAmount} ${safeCurrency}</strong>/${interval} plan to pick up right where you left off.</p>`
        : `<p>Your <strong>${safeTierName}</strong> membership with ${safeCreatorName} is due for renewal.</p>
           <p>Plan: <strong>${safeAmount} ${safeCurrency}</strong>/${interval}<br />
           Renewal date: ${safeExpiresAt}</p>
           <p>${autoRenew ? "Your Mobile Money renewal is set up to be charged automatically. If you'd rather pay by card or update your payment details, open the renewal page below." : "Renew on the renewal page to keep your benefits and community access without a gap."}</p>`;

    return {
      headerColor: "#ea580c",
      headerTitle: "Subscription Renewal",
      title:
        data.status === "expired"
          ? `Your ${safeTierName} subscription has ended`
          : `Time to renew your ${safeTierName} subscription`,
      body,
      ctaText: "Renew Subscription",
      ctaUrl: renewalUrl,
      footerNote: "You can manage or cancel your subscription anytime from the renewal page.",
    };
  },
};