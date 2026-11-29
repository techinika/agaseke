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
    return `New gathering: ${data.gatheringTitle as string} by ${data.creatorName as string}`;
  },
  async buildTemplateData(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    const branding = handle ? await fetchCreatorBranding(handle, env, data) : null;
    return {
      headerColor: "#ea580c",
      headerTitle: branding ? escapeHtml(branding.brandName) : "New Event",
      ...(branding
        ? {
            whiteLabel: true,
            brandName: branding.brandName,
            brandLogoUrl: branding.brandLogoUrl,
            footerNote: `From ${escapeHtml(branding.brandName)}`,
          }
        : {}),
      title: `${data.creatorName as string} created a new gathering!`,
      body: `<table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;vertical-align:top;">Event</td><td style="padding:6px 0;font-weight:600;">${data.gatheringTitle as string}</td></tr>
               ${data.gatheringDescription ? `<tr><td style="padding:6px 0;color:#888;vertical-align:top;">About</td><td style="padding:6px 0;">${data.gatheringDescription as string}</td></tr>` : ""}
               <tr><td style="padding:6px 0;color:#888;">Date</td><td style="padding:6px 0;">${data.gatheringDate as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Time</td><td style="padding:6px 0;">${data.gatheringTime as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Location</td><td style="padding:6px 0;">${data.gatheringLocation as string}</td></tr>
             </table>`,
      ctaText: "View Event",
      ctaUrl: `${data.appUrl}/${data.creatorHandle as string}/gatherings/${data.gatheringId as string}`,
    };
  },
};

export const gatheringRsvp: EmailService = {
  purpose: "gathering_rsvp",
  async resolveRecipients(data) {
    const email = await fetchCreatorEmail(data.creatorId as string, data.env as Env);
    return { to: email };
  },
  buildSubject(data) {
    return `New RSVP: ${data.supporterName as string} for "${data.gatheringTitle as string}"`;
  },
  async buildTemplateData(data) {
    return {
      headerColor: "#059669",
      headerTitle: "New RSVP",
      title: `${data.supporterName as string} RSVP'd to "${data.gatheringTitle as string}"`,
      body: `<table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;">Supporter</td><td style="padding:6px 0;font-weight:600;">${data.supporterName as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Email</td><td style="padding:6px 0;">${data.supporterEmail as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Event</td><td style="padding:6px 0;">${data.gatheringTitle as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Date</td><td style="padding:6px 0;">${data.gatheringDate as string}</td></tr>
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
    return `Checked In: ${data.eventTitle as string}`;
  },
  async buildTemplateData(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    const branding = handle ? await fetchCreatorBranding(handle, env, data) : null;
    return {
      headerColor: "#059669",
      headerTitle: branding ? escapeHtml(branding.brandName) : "Checked In",
      ...(branding
        ? {
            whiteLabel: true,
            brandName: branding.brandName,
            brandLogoUrl: branding.brandLogoUrl,
            footerNote: `From ${escapeHtml(branding.brandName)}`,
          }
        : {}),
      title: `You're checked in to ${data.eventTitle as string}!`,
      body: `<p>You've been checked in by ${data.creatorName as string}.</p>
             <table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;">Event</td><td style="padding:6px 0;font-weight:600;">${data.eventTitle as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Date</td><td style="padding:6px 0;">${data.eventDate as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Time</td><td style="padding:6px 0;">${data.eventTime as string}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Location</td><td style="padding:6px 0;">${data.eventLocation as string}</td></tr>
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
    return `Check-in Update for ${data.eventTitle as string}`;
  },
  async buildTemplateData(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    const branding = handle ? await fetchCreatorBranding(handle, env, data) : null;
    return {
      headerColor: "#dc2626",
      headerTitle: branding ? escapeHtml(branding.brandName) : "Check-in Declined",
      ...(branding
        ? {
            whiteLabel: true,
            brandName: branding.brandName,
            brandLogoUrl: branding.brandLogoUrl,
            footerNote: `From ${escapeHtml(branding.brandName)}`,
          }
        : {}),
      title: `Check-in declined for ${data.eventTitle as string}`,
      body: `<p>Your check-in for <strong>${data.eventTitle as string}</strong> was declined.</p>
             ${data.note ? `<p><strong>Reason:</strong><br>${data.note as string}</p>` : ""}
             <p>If you believe this is a mistake, please contact ${data.creatorName as string} directly.</p>`,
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
    return `Check-in Status Updated: ${data.eventTitle as string}`;
  },
  async buildTemplateData(data, env) {
    const handle = String(data.creatorHandle || "").trim();
    const branding = handle ? await fetchCreatorBranding(handle, env, data) : null;
    return {
      headerColor: "#6b7280",
      headerTitle: branding ? escapeHtml(branding.brandName) : "Check-in Reverted",
      ...(branding
        ? {
            whiteLabel: true,
            brandName: branding.brandName,
            brandLogoUrl: branding.brandLogoUrl,
            footerNote: `From ${escapeHtml(branding.brandName)}`,
          }
        : {}),
      title: `Check-in status updated for ${data.eventTitle as string}`,
      body: `<p>Your check-in for <strong>${data.eventTitle as string}</strong> has been reverted.</p>
             <p>Your status is now <strong>Pending</strong>.</p>`,
    };
  },
};
