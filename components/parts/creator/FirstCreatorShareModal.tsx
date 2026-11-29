"use client";

import { useState } from "react";
import { Check, Copy, Sparkles } from "lucide-react";
import { doc, serverTimestamp, updateDoc } from "firebase/firestore";
import { toast } from "sonner";
import { db } from "@/db/firebase";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { QRCode } from "@/components/ui/QRCode";
import { t } from "@/lib/i18n";

interface FirstCreatorShareModalProps {
  handle: string;
  displayName?: string;
}

export function FirstCreatorShareModal({
  handle,
  displayName,
}: FirstCreatorShareModalProps) {
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dismissedLocally, setDismissedLocally] = useState(false);

  if (!handle || dismissedLocally) return null;

  const publicUrl = `https://agaseke.me/${handle}`;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      toast.success(t("creatorLayout.pageLinkCopied"));
      setTimeout(() => setCopied(false), 2500);
    } catch {
      toast.error(t("creatorLayout.copyPageLink"));
    }
  };

  const handleComplete = async () => {
    setSaving(true);
    try {
      await updateDoc(doc(db, "creators", handle), {
        sharePromptPending: false,
        firstShareCompletedAt: serverTimestamp(),
      });
      setDismissedLocally(true);
      window.dispatchEvent(new Event("agaseke:refresh-auth"));
    } catch (error) {
      console.error("Failed to mark first share prompt complete:", error);
      toast.error("Could not continue right now. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={() => {}}
      preventClose
      hideCloseButton
      size="md"
      title={t("creatorHome.firstShare.title")}
      description={t("creatorHome.firstShare.description")}
      footer={
        <div className="flex w-full justify-end">
          <Button
            fullWidth
            size="lg"
            variant="primary"
            loading={saving}
            onClick={() => void handleComplete()}
          >
            {saving
              ? t("creatorHome.firstShare.saving")
              : t("creatorHome.firstShare.continue")}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="flex items-center gap-3 rounded-control border border-line bg-brand-soft/60 p-3.5 text-label text-fg">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-brand-strong text-on-brand">
            <Sparkles className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="font-semibold text-fg">
              {displayName ? `${displayName} (@${handle})` : `@${handle}`}
            </p>
            <p className="text-caption text-muted-fg">
              {t("creatorHome.firstShare.linkLabel")}
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1 rounded-control border border-line bg-surface-raised px-3.5 py-2.5">
            <p className="truncate font-mono text-label text-fg">{publicUrl}</p>
          </div>
          <Button
            variant={copied ? "secondary" : "primary"}
            size="md"
            className="shrink-0 whitespace-nowrap"
            onClick={() => void handleCopyLink()}
            leadingIcon={
              copied ? (
                <Check className="size-4 text-success" aria-hidden="true" />
              ) : (
                <Copy className="size-4" aria-hidden="true" />
              )
            }
          >
            {copied
              ? t("creatorHome.firstShare.copied")
              : t("creatorHome.firstShare.copyLink")}
          </Button>
        </div>

        <div className="flex justify-center rounded-card border border-line bg-surface-raised p-4">
          <QRCode
            value={publicUrl}
            size={180}
            title={t("creator.shareTitle", { name: displayName || handle })}
            hint={t("creatorHome.firstShare.qrHint")}
            fileName={`agaseke-${handle}-qr.png`}
          />
        </div>
      </div>
    </Dialog>
  );
}
