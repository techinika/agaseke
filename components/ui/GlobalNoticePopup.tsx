"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, ExternalLink, Megaphone, X } from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { auth } from "@/db/firebase";
import { Button, buttonClasses } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { t } from "@/lib/i18n";
import {
  isNoticeVisibleToUser,
  sanitizeNoticeUrl,
  type SystemNotice,
} from "@/lib/notices";

const LOCAL_DISMISSED_KEY = "agaseke_dismissed_notices";

function readLocalDismissed(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(LOCAL_DISMISSED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

function writeLocalDismissed(ids: Set<string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_DISMISSED_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore storage failures
  }
}

export function GlobalNoticePopup() {
  const { user, profile, creator, isCreator, loading: authLoading } = useAuth();
  const [notices, setNotices] = useState<SystemNotice[]>([]);
  const [localDismissed, setLocalDismissed] = useState<Set<string>>(() =>
    readLocalDismissed(),
  );

  const profileDismissed = useMemo(() => {
    const list = (profile as { dismissedNotices?: unknown } | null)?.dismissedNotices;
    if (!Array.isArray(list)) return new Set<string>();
    return new Set(list.filter((item): item is string => typeof item === "string"));
  }, [profile]);

  const userIsCreator = Boolean(isCreator || creator?.handle);

  const loadActiveNotices = useCallback(async () => {
    try {
      const headers: Record<string, string> = {};
      if (auth.currentUser) {
        const token = await auth.currentUser.getIdToken();
        if (token) headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch("/api/notices/active", { headers });
      if (!res.ok) return;
      const payload = (await res.json()) as { notices?: SystemNotice[] };
      if (Array.isArray(payload.notices)) {
        setNotices(payload.notices);
      }
    } catch {
      // keep silent in public/user UI on transient network failures
    }
  }, []);

  useEffect(() => {
    if (authLoading) return;
    queueMicrotask(() => {
      void loadActiveNotices();
    });
  }, [authLoading, user?.uid, userIsCreator, loadActiveNotices]);

  const dismissNotice = useCallback(async (noticeId: string) => {
    setLocalDismissed((prev) => {
      const next = new Set(prev);
      next.add(noticeId);
      writeLocalDismissed(next);
      return next;
    });

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (auth.currentUser) {
        const token = await auth.currentUser.getIdToken();
        if (token) headers.Authorization = `Bearer ${token}`;
      }
      await fetch("/api/notices/dismiss", {
        method: "POST",
        headers,
        body: JSON.stringify({ noticeId }),
      });
    } catch {
      // local dismissal already hides the notice immediately
    }
  }, []);

  const visibleNotice = useMemo(() => {
    const dismissed = new Set([...localDismissed, ...profileDismissed]);
    return notices.find((notice) =>
      isNoticeVisibleToUser(notice, {
        isCreator: userIsCreator,
        dismissedIds: dismissed,
      }),
    );
  }, [notices, localDismissed, profileDismissed, userIsCreator]);

  if (!visibleNotice) return null;

  const safeHref =
    visibleNotice.actionType === "link"
      ? sanitizeNoticeUrl(visibleNotice.actionUrl)
      : null;
  const isInternalLink = Boolean(safeHref && safeHref.startsWith("/"));

  return (
    <aside
      role="region"
      aria-label={visibleNotice.title}
      className="fixed bottom-20 right-4 z-40 w-[min(22rem,calc(100vw-2rem))] rounded-card border border-line bg-surface p-4 text-fg shadow-float md:bottom-6 md:right-6"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-brand-soft text-brand-strong">
            <Megaphone className="size-4" aria-hidden="true" />
          </span>
          <span className="text-caption font-bold uppercase tracking-wide text-brand-strong">
            {t("notices.announcement")}
          </span>
        </div>
        <IconButton
          label={t("notices.close")}
          icon={<X className="size-4" />}
          variant="ghost"
          size="sm"
          className="-mr-1 -mt-1 size-8 min-h-8 min-w-8"
          onClick={() => void dismissNotice(visibleNotice.id)}
        />
      </div>

      <h2 className="mt-2.5 text-body font-bold leading-snug text-fg">
        {visibleNotice.title}
      </h2>
      <p className="mt-1 text-label leading-relaxed text-muted-fg">
        {visibleNotice.description}
      </p>

      <div className="mt-4 flex items-center justify-end gap-2">
        {safeHref ? (
          isInternalLink ? (
            <Link
              href={safeHref}
              onClick={() => void dismissNotice(visibleNotice.id)}
              className={buttonClasses({
                variant: "primary",
                size: "sm",
                className: "w-full justify-center",
              })}
            >
              <span>{visibleNotice.actionLabel || t("notices.openLink")}</span>
              <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
            </Link>
          ) : (
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => void dismissNotice(visibleNotice.id)}
              className={buttonClasses({
                variant: "primary",
                size: "sm",
                className: "w-full justify-center",
              })}
            >
              <span>{visibleNotice.actionLabel || t("notices.openLink")}</span>
              <ExternalLink className="size-4 shrink-0" aria-hidden="true" />
            </a>
          )
        ) : (
          <Button
            variant="primary"
            size="sm"
            fullWidth
            leadingIcon={<Check className="size-4" aria-hidden="true" />}
            onClick={() => void dismissNotice(visibleNotice.id)}
          >
            {visibleNotice.actionLabel || t("notices.gotIt")}
          </Button>
        )}
      </div>
    </aside>
  );
}
