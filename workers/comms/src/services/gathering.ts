import type { EmailService, Env } from "../types";
import { buildCreatorSenderAddress } from "../ses";
import { fetchSupporters, fetchCreatorEmail, fetchCreatorBranding } from "./helpers";
import { escapeHtml } from "./sanitize";

export const gatheringCreated: EmailService = {
  purpose: "gathering_created",
  async resolveRecipients(data, env) {
    const { emails, names } = await fetchSupporters(
      data.creatorId as string,
      env || (data.env as Env),
      { creatorHandle: data.creatorHandle as string | undefined },
    );
    return {
      to: emails,
      recipientMeta: Object.fromEntries(emails.map((e) => [e, { name: names[e] }])),
    };
  },
  async resolveSender(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    if (!handle) return undefined;
    const branding = await fetchCreatorBranding(handle, env, data);
    return buildCreatorSenderAddress({
      displayName: branding.brandName,
      handle,
      domain: "comms.agaseke.me",
    });
  },
  buildSubject(data) {
    return `New gathering: ${String(data.gatheringTitle || "")} by ${String(data.creatorName || "")}`;
  },
  async buildTemplateData(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    const branding = handle ? await fetchCreatorBranding(handle, env, data) : null;
    const safeCreatorName = escapeHtml(String(data.creatorName || branding?.brandName || "Creator"));
    const safeTitle = escapeHtml(String(data.gatheringTitle || ""));
    const safeDesc = data.gatheringDescription ? escapeHtml(String(data.gatheringDescription)) : "";
    const safeDate = escapeHtml(String(data.gatheringDate || ""));
    const safeTime = escapeHtml(String(data.gatheringTime || ""));
    const safeLocation = escapeHtml(String(data.gatheringLocation || ""));
    const gatheringId = String(data.gatheringId || "").trim();
    return {
      headerColor: "#ea580c",
      headerTitle: branding ? escapeHtml(branding.brandName) : "New Event",
      ...(branding
        ? {
            whiteLabel: true,
            brandName: branding.brandName,
            brandLogoUrl: branding.brandLogoUrl,
            footerNote: `From ${escapeHtml(branding.brandName)} · You are receiving this email because you supported ${escapeHtml(branding.brandName)}.`,
          }
        : {}),
      title: `${safeCreatorName} created a new gathering!`,
      body: `<table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;vertical-align:top;">Event</td><td style="padding:6px 0;font-weight:600;">${safeTitle}</td></tr>
               ${safeDesc ? `<tr><td style="padding:6px 0;color:#888;vertical-align:top;">About</td><td style="padding:6px 0;">${safeDesc}</td></tr>` : ""}
               <tr><td style="padding:6px 0;color:#888;">Date</td><td style="padding:6px 0;">${safeDate}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Time</td><td style="padding:6px 0;">${safeTime}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Location</td><td style="padding:6px 0;">${safeLocation}</td></tr>
             </table>`,
      ctaText: "View Event",
      ctaUrl: `${data.appUrl}/${encodeURIComponent(handle)}/gatherings/${encodeURIComponent(gatheringId)}`,
    };
  },
};

export const gatheringRsvp: EmailService = {
  purpose: "gathering_rsvp",
  async resolveRecipients(data, env) {
    const email = await fetchCreatorEmail(
      String(data.creatorId || ""),
      env || (data.env as Env),
      typeof data.creatorHandle === "string" ? data.creatorHandle : undefined,
    );
    return { to: email };
  },
  buildSubject(data) {
    return `New RSVP: ${String(data.supporterName || "Supporter")} for "${String(data.gatheringTitle || "")}"`;
  },
  async buildTemplateData(data) {
    const safeSupporterName = escapeHtml(String(data.supporterName || "Supporter"));
    const safeSupporterEmail = escapeHtml(String(data.supporterEmail || ""));
    const safeTitle = escapeHtml(String(data.gatheringTitle || ""));
    const safeDate = escapeHtml(String(data.gatheringDate || ""));
    return {
      headerColor: "#059669",
      headerTitle: "New RSVP",
      title: `${safeSupporterName} RSVP'd to "${safeTitle}"`,
      body: `<table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;">Supporter</td><td style="padding:6px 0;font-weight:600;">${safeSupporterName}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Email</td><td style="padding:6px 0;">${safeSupporterEmail}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Event</td><td style="padding:6px 0;">${safeTitle}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Date</td><td style="padding:6px 0;">${safeDate}</td></tr>
             </table>`,
      ctaText: "View Attendees",
      ctaUrl: `${data.appUrl}/creator/gatherings`,
    };
  },
};

export const gatheringCheckin: EmailService = {
  purpose: "gathering_checkin",
  async resolveRecipients(data) {
    return { to: data.supporterEmail as string };
  },
  async resolveSender(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    if (!handle) return undefined;
    const branding = await fetchCreatorBranding(handle, env, data);
    return buildCreatorSenderAddress({
      displayName: branding.brandName,
      handle,
      domain: "comms.agaseke.me",
    });
  },
  buildSubject(data) {
    return `Checked In: ${String(data.eventTitle || "")}`;
  },
  async buildTemplateData(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    const branding = handle ? await fetchCreatorBranding(handle, env, data) : null;
    const safeEventTitle = escapeHtml(String(data.eventTitle || ""));
    const safeCreatorName = escapeHtml(String(data.creatorName || branding?.brandName || "the organizer"));
    const safeEventDate = escapeHtml(String(data.eventDate || ""));
    const safeEventTime = escapeHtml(String(data.eventTime || ""));
    const safeEventLocation = escapeHtml(String(data.eventLocation || ""));
    return {
      headerColor: "#059669",
      headerTitle: branding ? escapeHtml(branding.brandName) : "Checked In",
      ...(branding
        ? {
            whiteLabel: true,
            brandName: branding.brandName,
            brandLogoUrl: branding.brandLogoUrl,
            footerNote: `From ${escapeHtml(branding.brandName)} · You are receiving this email because you registered for an event by ${escapeHtml(branding.brandName)}.`,
          }
        : {}),
      title: `You're checked in to ${safeEventTitle}!`,
      body: `<p>You've been checked in by ${safeCreatorName}.</p>
             <table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;">Event</td><td style="padding:6px 0;font-weight:600;">${safeEventTitle}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Date</td><td style="padding:6px 0;">${safeEventDate}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Time</td><td style="padding:6px 0;">${safeEventTime}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Location</td><td style="padding:6px 0;">${safeEventLocation}</td></tr>
             </table>
             <p>Enjoy the event!</p>`,
    };
  },
};

export const gatheringDeclined: EmailService = {
  purpose: "gathering_declined",
  async resolveRecipients(data) {
    return { to: data.supporterEmail as string };
  },
  async resolveSender(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    if (!handle) return undefined;
    const branding = await fetchCreatorBranding(handle, env, data);
    return buildCreatorSenderAddress({
      displayName: branding.brandName,
      handle,
      domain: "comms.agaseke.me",
    });
  },
  buildSubject(data) {
    return `Check-in Update for ${String(data.eventTitle || "")}`;
  },
  async buildTemplateData(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    const branding = handle ? await fetchCreatorBranding(handle, env, data) : null;
    const safeEventTitle = escapeHtml(String(data.eventTitle || ""));
    const safeNote = data.note ? escapeHtml(String(data.note)) : "";
    const safeCreatorName = escapeHtml(String(data.creatorName || branding?.brandName || "the organizer"));
    return {
      headerColor: "#dc2626",
      headerTitle: branding ? escapeHtml(branding.brandName) : "Check-in Declined",
      ...(branding
        ? {
            whiteLabel: true,
            brandName: branding.brandName,
            brandLogoUrl: branding.brandLogoUrl,
            footerNote: `From ${escapeHtml(branding.brandName)} · You are receiving this email because you registered for an event by ${escapeHtml(branding.brandName)}.`,
          }
        : {}),
      title: `Check-in declined for ${safeEventTitle}`,
      body: `<p>Your check-in for <strong>${safeEventTitle}</strong> was declined.</p>
             ${safeNote ? `<p><strong>Reason:</strong><br>${safeNote}</p>` : ""}
             <p>If you believe this is a mistake, please contact ${safeCreatorName} directly.</p>`,
    };
  },
};

export const gatheringUndo: EmailService = {
  purpose: "gathering_undo",
  async resolveRecipients(data) {
    return { to: data.supporterEmail as string };
  },
  async resolveSender(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    if (!handle) return undefined;
    const branding = await fetchCreatorBranding(handle, env, data);
    return buildCreatorSenderAddress({
      displayName: branding.brandName,
      handle,
      domain: "comms.agaseke.me",
    });
  },
  buildSubject(data) {
    return `Check-in Status Updated: ${String(data.eventTitle || "")}`;
  },
  async buildTemplateData(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    const branding = handle ? await fetchCreatorBranding(handle, env, data) : null;
    const safeEventTitle = escapeHtml(String(data.eventTitle || ""));
    return {
      headerColor: "#6b7280",
      headerTitle: branding ? escapeHtml(branding.brandName) : "Check-in Reverted",
      ...(branding
        ? {
            whiteLabel: true,
            brandName: branding.brandName,
            brandLogoUrl: branding.brandLogoUrl,
            footerNote: `From ${escapeHtml(branding.brandName)} · You are receiving this email because you registered for an event by ${escapeHtml(branding.brandName)}.`,
          }
        : {}),
      title: `Check-in status updated for ${safeEventTitle}`,
      body: `<p>Your check-in for <strong>${safeEventTitle}</strong> has been reverted.</p>
             <p>Your status is now <strong>Pending</strong>.</p>`,
    };
  },
};
