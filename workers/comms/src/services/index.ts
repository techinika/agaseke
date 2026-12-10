import type { EmailService, EmailPurpose } from "../types";

import { welcomeUser, welcomeCreator, profileLive } from "./welcome";
import { bookingRequest, bookingResponse, bookingCancelled } from "./booking";
import { gatheringCreated, gatheringRsvp, gatheringCheckin, gatheringDeclined, gatheringUndo } from "./gathering";
import { storeOrder, storeStatus } from "./store";
import { messageNew, messageDigest } from "./message";
import { payoutProcessed } from "./payout";
import { supportReceived, supportThankYou } from "./support";
import { contentNew, contentComment, contentLikesMilestone } from "./content";
import { verificationRequest, verificationFeedback } from "./verification";
import { withdrawalRequest } from "./withdrawal";
import { broadcast } from "./broadcast";
import { subscriptionRenewalReminder } from "./renewal";
import { testEmail } from "./testEmail";

const registry: Partial<Record<EmailPurpose, EmailService>> = {
  welcome_user: welcomeUser,
  welcome_creator: welcomeCreator,
  profile_live: profileLive,
  booking_request: bookingRequest,
  booking_response: bookingResponse,
  booking_cancelled: bookingCancelled,
  gathering_created: gatheringCreated,
  gathering_rsvp: gatheringRsvp,
  gathering_checkin: gatheringCheckin,
  gathering_declined: gatheringDeclined,
  gathering_undo: gatheringUndo,
  store_order: storeOrder,
  store_status: storeStatus,
  message_new: messageNew,
  message_digest: messageDigest,
  payout_processed: payoutProcessed,
  support_received: supportReceived,
  support_thank_you: supportThankYou,
  content_new: contentNew,
  content_comment: contentComment,
  content_likes_milestone: contentLikesMilestone,
  verification_request: verificationRequest,
  withdrawal_request: withdrawalRequest,
  verification_feedback: verificationFeedback,
  broadcast,
  subscription_renewal_reminder: subscriptionRenewalReminder,
  test_email: testEmail,
};

export function getService(purpose: EmailPurpose): EmailService | undefined {
  return registry[purpose];
}

export function listPurposes(): EmailPurpose[] {
  return Object.keys(registry) as EmailPurpose[];
}
