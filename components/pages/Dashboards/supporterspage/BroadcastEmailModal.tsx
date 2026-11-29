"use client";

import { useState } from "react";
import { Link2, Send } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { RichEmailComposer } from "@/components/parts/comms/RichEmailComposer";
import {
  hasMeaningfulEmailContent,
  htmlToPlainText,
} from "@/lib/emailSanitizer";

export interface SupporterBroadcastForm {
  subject: string;
  htmlMessage: string;
  message: string;
  ctaText?: string;
  ctaUrl?: string;
}

export default function BroadcastEmailModal({
  emailForm,
  setEmailForm,
  onClose,
  onSend,
  sending,
  recipientCount,
  creatorName,
  creatorHandle,
}: {
  emailForm: SupporterBroadcastForm;
  setEmailForm: (form: SupporterBroadcastForm) => void;
  onClose: () => void;
  onSend: () => void;
  sending: boolean;
  recipientCount: number;
  creatorName?: string;
  creatorHandle?: string;
}) {
  const [uploadingImage, setUploadingImage] = useState(false);

  const hasBody =
    hasMeaningfulEmailContent(emailForm.htmlMessage) ||
    emailForm.message.trim().length > 0;

  return (
    <Dialog
      open
      onClose={onClose}
      title="Email Your Supporters"
      description={`Send a rich email update with links and images to ${recipientCount} supporter${recipientCount !== 1 ? "s" : ""}`}
      size="lg"
      footer={
        <div className="grid grid-cols-2 gap-3">
          <Button variant="secondary" fullWidth onClick={onClose}>
            Cancel
          </Button>
          <Button
            fullWidth
            onClick={onSend}
            disabled={
              sending || uploadingImage || !emailForm.subject.trim() || !hasBody
            }
            loading={sending}
            leadingIcon={<Send className="size-4" />}
          >
            {sending ? "Sending..." : "Send Email"}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {creatorHandle && (
          <p className="rounded-control border border-line bg-surface-sunken px-3.5 py-2.5 text-caption text-muted-fg">
            Sending as{" "}
            <span className="font-semibold text-fg">
              {creatorName || creatorHandle} &lt;{creatorHandle}@comms.agaseke.me&gt;
            </span>{" "}
            with a &ldquo;Sent via Agaseke&rdquo; footer.
          </p>
        )}
        <Input
          label="Subject *"
          value={emailForm.subject}
          onChange={(e) =>
            setEmailForm({ ...emailForm, subject: e.target.value })
          }
          placeholder="e.g. A thank you & new update for [NAME]"
        />

        <div className="space-y-2">
          <label className="block text-label font-medium text-fg">
            Message *
          </label>
          <RichEmailComposer
            value={emailForm.htmlMessage}
            onChange={(html) =>
              setEmailForm({
                ...emailForm,
                htmlMessage: html,
                message: htmlToPlainText(html),
              })
            }
            subject={emailForm.subject}
            senderHeader={creatorName || "Creator Update"}
            ctaText={emailForm.ctaText || ""}
            ctaUrl={emailForm.ctaUrl || ""}
            ownerHandle={creatorHandle || "agaseke-creator"}
            disabled={sending}
            onUploadingChange={setUploadingImage}
            minHeightClassName="min-h-48"
            placeholder="Write a personal note to [NAME]... Format text, add links, or drop an image in the middle."
          />
        </div>

        <div className="rounded-card border border-line bg-surface-sunken p-4">
          <div className="mb-3 flex items-center gap-2 text-caption font-semibold text-muted-fg">
            <Link2 className="size-4 text-brand-strong" aria-hidden="true" />
            <span>Optional action button (CTA)</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              aria-label="Button label"
              value={emailForm.ctaText || ""}
              onChange={(e) =>
                setEmailForm({ ...emailForm, ctaText: e.target.value })
              }
              placeholder="e.g. Visit my page"
            />
            <Input
              aria-label="Button URL"
              type="url"
              value={emailForm.ctaUrl || ""}
              onChange={(e) =>
                setEmailForm({ ...emailForm, ctaUrl: e.target.value })
              }
              placeholder="https://agaseke.me/..."
            />
          </div>
        </div>
      </div>
    </Dialog>
  );
}
