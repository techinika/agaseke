import type { Queue } from "@cloudflare/workers-types";

export type EmailPurpose =
  | "welcome_user"
  | "welcome_creator"
  | "profile_live"
  | "booking_request"
  | "booking_response"
  | "booking_cancelled"
  | "gathering_created"
  | "gathering_rsvp"
  | "gathering_checkin"
  | "gathering_declined"
  | "gathering_undo"
  | "message_new"
  | "message_digest"
  | "store_order"
  | "store_status"
  | "support_received"
  | "support_thank_you"
  | "payout_processed"
  | "content_new"
  | "content_comment"
  | "content_likes_milestone"
  | "booking_reminder"
  | "verification_request"
  | "withdrawal_request"
  | "verification_feedback"
  | "broadcast"
  | "subscription_renewal_reminder"
  | "test_email";

export interface Env {
  FIREBASE_API_KEY: string;
  FIREBASE_PROJECT_ID: string;
  FIREBASE_CLIENT_EMAIL: string;
  FIREBASE_PRIVATE_KEY: string;
  FROM_EMAIL: string;
  FROM_NAME: string;
  APP_URL: string;
  ASSETS_URL: string;
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;
  AWS_REGION?: string;
  ADMIN_EMAIL?: string;
  INTERNAL_AUTH_SECRET: string;
  COMMS_WEBHOOK_SECRET?: string;
  AGASEKE_EMAIL_QUEUE: Queue<EmailQueueMessage>;
}

export type BulkEmailPurpose =
  | "broadcast"
  | "message_digest"
  | "content_new";

export interface EmailQueueMessage {
  purpose: BulkEmailPurpose;
  to: string[];
  data: Record<string, unknown>;
  recipientMeta?: Record<string, { name?: string; handle?: string }>;
  retryHop?: number;
}

export interface CommsRequest {
  purpose: EmailPurpose;
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  data: Record<string, unknown>;
}

export interface CommsResponse {
  success: boolean;
  messageId?: string;
  purpose: EmailPurpose;
  recipientCount: number;
  queued?: boolean;
  delivery?: {
    from: string;
    to: string[];
    region: string;
    durationMs: number;
  };
}

export interface EmailTemplateData {
  headerColor: string;
  headerTitle: string;
  title: string;
  body: string;
  ctaText?: string;
  ctaUrl?: string;
  footerNote?: string;
  extraStyles?: string;
  extraContent?: string;
  whiteLabel?: boolean;
  brandName?: string;
  brandLogoUrl?: string;
}

export interface EmailService {
  purpose: EmailPurpose;
  resolveRecipients(data: Record<string, unknown>, env: Env): Promise<EmailAddresses>;
  resolveSender?(
    data: Record<string, unknown>,
    env: Env,
  ): Promise<string | undefined> | string | undefined;
  buildTemplateData(data: Record<string, unknown>, env: Env): Promise<EmailTemplateData>;
  buildSubject(data: Record<string, unknown>): string;
}

export interface RecipientInfo {
  name?: string;
  handle?: string;
}

export interface EmailAddresses {
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  recipientMeta?: Record<string, RecipientInfo>;
}
