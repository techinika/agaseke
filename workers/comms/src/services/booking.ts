import type { EmailService } from "../types";
import { escapeHtml, sanitizeCalendarUrl, sanitizeEmailUrl } from "./sanitize";

export const bookingRequest: EmailService = {
  purpose: "booking_request",
  async resolveRecipients(data) {
    return { to: data.creatorEmail as string };
  },
  buildSubject(data) {
    return `New booking request from ${String(data.bookerName || "a supporter")}`;
  },
  async buildTemplateData(data) {
    const safeBookerName = escapeHtml(String(data.bookerName || "Supporter"));
    const safeBookerEmail = escapeHtml(String(data.bookerEmail || ""));
    const safeDate = escapeHtml(String(data.preferredDate || ""));
    const safeTime = escapeHtml(String(data.preferredTime || ""));
    const safeType = escapeHtml(String(data.preferredType || ""));
    const safeTier = data.tierName ? escapeHtml(String(data.tierName)) : "";
    const safeAmount = data.paymentAmount ? escapeHtml(String(data.paymentAmount)) : "";
    const safeCurrency = escapeHtml(String(data.currency || ""));
    const safeReason = data.reason ? escapeHtml(String(data.reason)) : "";

    return {
      headerColor: "#2563eb",
      headerTitle: "New Booking Request",
      title: `You have a new booking request from ${safeBookerName}`,
      body: `<table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;">From</td><td style="padding:6px 0;font-weight:600;">${safeBookerName}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Email</td><td style="padding:6px 0;">${safeBookerEmail}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Date</td><td style="padding:6px 0;">${safeDate}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Time</td><td style="padding:6px 0;">${safeTime}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Type</td><td style="padding:6px 0;text-transform:capitalize;">${safeType}</td></tr>
               ${safeTier ? `<tr><td style="padding:6px 0;color:#888;">Tier</td><td style="padding:6px 0;">${safeTier}</td></tr>` : ""}
               ${safeAmount ? `<tr><td style="padding:6px 0;color:#888;">Amount</td><td style="padding:6px 0;font-weight:600;">${safeAmount} ${safeCurrency}</td></tr>` : ""}
             </table>
             ${safeReason ? `<p><strong>Reason:</strong><br>${safeReason}</p>` : ""}`,
      ctaText: "Manage Bookings",
      ctaUrl: `${data.appUrl}/creator/bookings`,
    };
  },
};

export const bookingCancelled: EmailService = {
  purpose: "booking_cancelled",
  async resolveRecipients(data) {
    return { to: data.bookerEmail as string };
  },
  buildSubject(data) {
    return `Your booking with ${String(data.creatorName || "the creator")} has been cancelled`;
  },
  async buildTemplateData(data) {
    const safeCreatorName = escapeHtml(String(data.creatorName || "Creator"));
    const safeDate = escapeHtml(String(data.bookingDate || ""));
    const safeTime = escapeHtml(String(data.bookingTime || ""));
    const safeType = escapeHtml(String(data.preferredType || ""));
    const safeLocation = data.meetingLocation ? escapeHtml(String(data.meetingLocation)) : "";
    const safeTier = data.tierName ? escapeHtml(String(data.tierName)) : "";
    const handle = String(data.creatorHandle || "").trim();

    return {
      headerColor: "#dc2626",
      headerTitle: "Booking Cancelled",
      title: `Your booking with ${safeCreatorName} has been cancelled`,
      body: `<p>We're sorry, but your booking with <strong>${safeCreatorName}</strong> has been cancelled.</p>
             <table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;">Creator</td><td style="padding:6px 0;font-weight:600;">${safeCreatorName}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Date</td><td style="padding:6px 0;">${safeDate}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Time</td><td style="padding:6px 0;">${safeTime}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Type</td><td style="padding:6px 0;text-transform:capitalize;">${safeType}</td></tr>
               ${safeLocation ? `<tr><td style="padding:6px 0;color:#888;">Location</td><td style="padding:6px 0;">${safeLocation}</td></tr>` : ""}
               ${safeTier ? `<tr><td style="padding:6px 0;color:#888;">Tier</td><td style="padding:6px 0;">${safeTier}</td></tr>` : ""}
             </table>
             <p>If you already paid for this booking, a refund will be processed shortly. You can book another time below.</p>`,
      ctaText: "Book Again",
      ctaUrl: handle ? `${data.appUrl}/${encodeURIComponent(handle)}/booking` : `${data.appUrl}/explore`,
    };
  },
};

export const bookingResponse: EmailService = {
  purpose: "booking_response",
  async resolveRecipients(data) {
    return { to: data.bookerEmail as string };
  },
  buildSubject(data) {
    const status = data.status as string;
    const creatorName = String(data.creatorName || "the creator");
    return status === "accepted"
      ? `Your booking with ${creatorName} is confirmed!`
      : `Update on your booking request with ${creatorName}`;
  },
  async buildTemplateData(data) {
    const status = data.status as string;
    const accepted = status === "accepted";
    const safeCreatorName = escapeHtml(String(data.creatorName || "Creator"));
    const safeBookingDate = escapeHtml(String(data.bookingDate || ""));
    const safeBookingTime = escapeHtml(String(data.bookingTime || ""));
    const safeType = escapeHtml(String(data.preferredType || ""));
    const safeLocation = data.meetingLocation ? escapeHtml(String(data.meetingLocation)) : "";
    const safeTier = data.tierName ? escapeHtml(String(data.tierName)) : "";
    const safeNote = data.note ? escapeHtml(String(data.note)) : "";
    const handle = String(data.creatorHandle || "").trim();

    const safeGoogleCal = accepted ? sanitizeEmailUrl(data.googleCalUrl) : null;
    const safeYahooCal = accepted ? sanitizeEmailUrl(data.yahooCalUrl) : null;
    const safeIcs = accepted ? sanitizeCalendarUrl(data.icsUrl) : null;

    const linkParts: string[] = [];
    if (safeGoogleCal) {
      linkParts.push(`<a href="${escapeHtml(safeGoogleCal)}" style="color:#2563eb;">Add to Google Calendar</a>`);
    }
    if (safeYahooCal) {
      linkParts.push(`<a href="${escapeHtml(safeYahooCal)}" style="color:#2563eb;">Yahoo Calendar</a>`);
    }
    if (safeIcs) {
      linkParts.push(`<a href="${escapeHtml(safeIcs)}" style="color:#2563eb;">Apple/Outlook</a>`);
    }

    const calendarLinks =
      linkParts.length > 0
        ? `<p style="margin-top:16px;">${linkParts.join(" &nbsp;&middot;&nbsp; ")}</p>`
        : "";

    return {
      headerColor: accepted ? "#059669" : "#dc2626",
      headerTitle: accepted ? "Booking Confirmed" : "Booking Update",
      title: accepted
        ? `Your booking with ${safeCreatorName} is confirmed!`
        : `Update on your booking request with ${safeCreatorName}`,
      body: `<p>${accepted ? "Great news! Your booking has been accepted." : "Unfortunately, your booking request was declined."}</p>
             <table style="width:100%;border-collapse:collapse;margin:8px 0;">
               <tr><td style="padding:6px 0;color:#888;">Creator</td><td style="padding:6px 0;font-weight:600;">${safeCreatorName}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Date</td><td style="padding:6px 0;">${safeBookingDate}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Time</td><td style="padding:6px 0;">${safeBookingTime}</td></tr>
               <tr><td style="padding:6px 0;color:#888;">Type</td><td style="padding:6px 0;text-transform:capitalize;">${safeType}</td></tr>
               ${safeLocation ? `<tr><td style="padding:6px 0;color:#888;">Location</td><td style="padding:6px 0;">${safeLocation}</td></tr>` : ""}
               ${safeTier ? `<tr><td style="padding:6px 0;color:#888;">Tier</td><td style="padding:6px 0;">${safeTier}</td></tr>` : ""}
             </table>
             ${safeNote ? `<p><strong>${accepted ? "Message" : "Reason"} from creator:</strong><br>${safeNote}</p>` : ""}
             ${calendarLinks}`,
      ...(accepted && handle
        ? { ctaText: "View Booking", ctaUrl: `${data.appUrl}/${encodeURIComponent(handle)}/booking` }
        : {}),
    };
  },
};
