"use client";

import Link from "next/link";
import {
  Wallet,
  TrendingUp,
  Users,
  Clock,
  FileText,
  Share2,
  AlertCircle,
  ChevronRight,
  Heart,
  Check,
} from "lucide-react";
import { useCreatorHome } from "./hooks/useCreatorHome";
import { Avatar } from "@/components/ui/Avatar";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { Money } from "@/components/ui/Money";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatDistanceToNow } from "date-fns";
import { formatMoney } from "@/lib/format/money";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import {
  isSuccessfulTransactionStatus,
  type EarningsSource,
} from "@/lib/payouts/earningsBreakdown";
import { CREATOR_SPACE_RECENT_TRANSACTIONS_LIMIT } from "./api";
import type { CreatorHomeTransaction, CreatorHomeTransactionType } from "./types";

const LOADING_COUNT = 4;

const SOURCE_LABELS: Record<EarningsSource, string> = {
  community: "Community subscriptions",
  support: "Support & gifts",
  store: "Store orders",
  booking: "Bookings",
  gathering: "Gatherings",
  referral: "Referral commissions",
  other: "Other",
};

function getTransactionTypeLabel(type: CreatorHomeTransactionType): string {
  switch (type) {
    case "community":
      return t("creatorHome.txTypeCommunity");
    case "store":
      return t("creatorHome.txTypeStore");
    case "booking":
      return t("creatorHome.txTypeBooking");
    case "gathering":
      return t("creatorHome.txTypeGathering");
    case "gift":
      return t("creatorHome.txTypeGift");
    case "support":
    default:
      return t("creatorHome.txTypeSupport");
  }
}

function getTransactionTypeTone(type: CreatorHomeTransactionType): BadgeTone {
  switch (type) {
    case "community":
      return "brand";
    case "store":
      return "info";
    case "booking":
    case "gathering":
      return "success";
    case "gift":
    case "support":
    default:
      return "neutral";
  }
}

function getTransactionStatusBadge(status?: string): { label: string; tone: BadgeTone } | null {
  if (isSuccessfulTransactionStatus(status)) return null;
  const normalized = (status || "pending").trim().toLowerCase();
  if (normalized === "pending" || normalized === "processing" || normalized === "initiated") {
    return { label: t("creatorHome.txStatusPending"), tone: "warning" };
  }
  if (normalized === "cancelled" || normalized === "canceled" || normalized === "stalled") {
    return { label: t("creatorHome.txStatusCancelled"), tone: "neutral" };
  }
  return { label: t("creatorHome.txStatusFailed"), tone: "danger" };
}

function formatSupportRelativeTime(value: unknown): string | null {
  if (!value) return null;
  let date: Date | null = null;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) date = parsed;
  } else if (typeof value === "object") {
    const obj = value as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof obj.toDate === "function") {
      date = obj.toDate();
    } else {
      const secs = typeof obj.seconds === "number" ? obj.seconds : obj._seconds;
      if (typeof secs === "number" && Number.isFinite(secs)) {
        date = new Date(secs * 1000);
      }
    }
  }
  if (!date || Number.isNaN(date.getTime())) return null;
  return formatDistanceToNow(date, { addSuffix: true });
}

export function CreatorHome() {
  const { creator, stats, supports, transactions, loading, error, refetch } = useCreatorHome();
  const unverified = creator && !creator.verified;
  const currency = stats?.currency || "";
  const balances = stats?.perCurrencyBalances ?? [];
  const pendingBalances = balances.filter((b) => b.pending > 0 || b.currency === currency);
  const earningsBalances = balances.filter((b) => b.earnings > 0 || b.currency === currency);
  const communityEntries = Object.entries(stats?.earningsBreakdown?.communityByCurrency ?? {}).filter(
    ([, amt]) => amt > 0,
  );
  const recentTransactions: CreatorHomeTransaction[] = (
    transactions && transactions.length > 0
      ? transactions
      : (supports ?? []).map((s) => ({
          id: s.id,
          type: "support" as const,
          name: s.name,
          amount: s.amount,
          currency: s.currency,
          createdAt: s.createdAt,
          anonymous: s.anonymous,
          status: "successful",
        }))
  ).slice(0, CREATOR_SPACE_RECENT_TRANSACTIONS_LIMIT);

  const breakdownEntries = (() => {
    const entries = [...(stats?.earningsBreakdown?.sources ?? [])];
    if (creator?.communityEnabled && !entries.some((e) => e.source === "community")) {
      entries.unshift({
        source: "community",
        amounts: [{ currency: currency || "RWF", amount: 0 }],
      });
    }
    return entries;
  })();

  const shareCreatorLink = () => {
    if (typeof navigator !== "undefined" && navigator.share) {
      void navigator.share({
        title: creator?.name || "Agaseke Creator",
        text: `Support ${creator?.name} on Agaseke`,
        url: `https://agaseke.me/${creator?.handle}`,
      });
    }
  };

  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label={t("common.loading")}
        className="mx-auto max-w-2xl px-4 pt-4 pb-24"
      >
        <div className="grid gap-3 md:grid-cols-2 mb-6">
          {Array.from({ length: LOADING_COUNT }).map((_, i) => (
            <Card key={i} className="p-4">
              <div className="flex items-center justify-between mb-2">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="size-5" rounded="full" />
              </div>
              <Skeleton className="h-7 w-2/3" />
              <Skeleton className="mt-4 h-4 w-1/3" />
            </Card>
          ))}
        </div>
        <div className="space-y-3" aria-hidden="true">
          <Skeleton className="h-6 w-40" />
          <Card className="p-3 flex items-center gap-3">
            <Skeleton className="size-9 shrink-0" rounded="full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
            <Skeleton className="h-5 w-16" />
          </Card>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-2xl px-4 pt-4 pb-24 text-center">
        <ErrorState
          title={t("creatorHome.loadErrorTitle")}
          description={t("creatorHome.loadErrorBody")}
          onRetry={() => void refetch()}
          retryLabel={t("common.retry")}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-4 pt-4 pb-24">
      {unverified && (
        <Card className="border-warning border-2 bg-warning-bg/50 p-4 mb-6 flex items-start gap-3">
          <AlertCircle className="size-5 shrink-0 text-warning" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-body font-bold text-warning">
              {t("creatorHome.verificationRequired")}
            </p>
            <p className="mt-1 text-label text-muted-fg">
              {t("creatorHome.verificationHint")}
            </p>
            <Link
              href="/creator/settings?tab=verification"
              className={buttonClasses({
                variant: "secondary",
                size: "sm",
                className: "mt-3",
              })}
            >
              {t("creatorHome.verifyNow")}{" "}
              <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
          </div>
        </Card>
      )}

      <div className="grid gap-3 md:grid-cols-2 mb-6">
        <Card className="flex flex-col p-4 border-success/20">
          <div className="flex items-center justify-between">
            <p className="text-label font-semibold text-muted-fg">
              {t("creatorHome.availableBalance")}
            </p>
            <Wallet className="size-5 text-success" aria-hidden="true" />
          </div>
          <div className="mt-1 flex flex-col gap-0.5">
            {pendingBalances.length > 0 ? (
              pendingBalances.map((balance, index) => (
                <Money
                  key={balance.currency}
                  value={balance.pending}
                  currency={balance.currency}
                  className={cn(
                    "tabular-nums",
                    index === 0
                      ? "text-body-lg font-bold text-fg"
                      : "text-label font-semibold text-muted-fg",
                  )}
                />
              ))
            ) : (
              <Money
                value={stats?.pending ?? 0}
                currency={currency}
                className="text-body-lg font-bold text-fg tabular-nums"
              />
            )}
          </div>
          <Link
            href="/creator/payouts"
            className={buttonClasses({
              variant: "ghost",
              size: "sm",
              className: "mt-auto gap-1 text-brand-strong",
            })}
          >
            {t("creatorHome.viewDetails")}{" "}
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        </Card>
        <Card className="flex flex-col p-4 border-brand-strong/20">
          <div className="flex items-center justify-between">
            <p className="text-label font-semibold text-muted-fg">
              {t("creatorHome.allTimeEarnings")}
            </p>
            <TrendingUp className="size-5 text-brand-strong" aria-hidden="true" />
          </div>
          <div className="mt-1 flex flex-col gap-0.5">
            {earningsBalances.length > 0 ? (
              earningsBalances.map((balance, index) => (
                <Money
                  key={balance.currency}
                  value={balance.earnings}
                  currency={balance.currency}
                  className={cn(
                    "tabular-nums",
                    index === 0
                      ? "text-body-lg font-bold text-fg"
                      : "text-label font-semibold text-muted-fg",
                  )}
                />
              ))
            ) : (
              <Money
                value={stats?.totalEarnings ?? 0}
                currency={currency}
                className="text-body-lg font-bold text-fg tabular-nums"
              />
            )}
            {communityEntries.length > 0 && (
              <p className="mt-1 text-caption font-semibold text-brand-strong">
                {t("creatorHome.communityEarningsLabel", {
                  amount: communityEntries
                    .map(([cur, amt]) => formatMoney(amt, cur))
                    .join(" · "),
                })}
              </p>
            )}
          </div>
          <Link
            href="/creator/payouts"
            className={buttonClasses({
              variant: "ghost",
              size: "sm",
              className: "mt-auto gap-1 text-brand-strong",
            })}
          >
            {t("creatorHome.viewDetails")}{" "}
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        </Card>
        <Card className="flex flex-col p-4 border-info/20">
          <div className="flex items-center justify-between">
            <p className="text-label font-semibold text-muted-fg">
              {t("creatorHome.supporters")}
            </p>
            <Users className="size-5 text-info" aria-hidden="true" />
          </div>
          <div className="mt-1">
            <span className="text-body-lg font-bold text-fg tabular-nums">
              {stats?.supporters?.toLocaleString() ?? "0"}
            </span>
          </div>
          <Link
            href="/creator/supporters"
            className={buttonClasses({
              variant: "ghost",
              size: "sm",
              className: "mt-auto gap-1 text-brand-strong",
            })}
          >
            {t("creatorHome.viewDetails")}{" "}
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        </Card>
        <Card className="flex flex-col p-4 border-info/20">
          <div className="flex items-center justify-between">
            <p className="text-label font-semibold text-muted-fg">
              {t("creatorHome.nextPayout")}
            </p>
            <Clock className="size-5 text-info" aria-hidden="true" />
          </div>
          <div className="mt-1">
            <span className="text-body-lg font-bold text-fg">
              {stats?.hasPayout
                ? t("creatorHome.payoutScheduled")
                : t("creatorHome.noPayoutYet")}
            </span>
          </div>
          <Link
            href="/creator/payouts"
            className={buttonClasses({
              variant: "ghost",
              size: "sm",
              className: "mt-auto gap-1 text-brand-strong",
            })}
          >
            {t("creatorHome.viewDetails")}{" "}
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        </Card>
      </div>

      {breakdownEntries.length > 0 && (
        <Card className="mb-6 p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <p className="text-label font-semibold text-muted-fg">
              {t("creatorHome.earningsBreakdownTitle")}
            </p>
            {creator?.communityEnabled && (
              <Badge tone="brand">{t("creatorHome.txTypeCommunity")}</Badge>
            )}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
            {breakdownEntries.map((entry) => (
              <div
                key={entry.source}
                className="rounded-control border border-line bg-surface-sunken px-3 py-2.5"
              >
                <p className="text-caption font-semibold text-muted-fg">
                  {SOURCE_LABELS[entry.source]}
                </p>
                <div className="mt-1 space-y-0.5">
                  {entry.amounts.map((item) => (
                    <div key={item.currency}>
                      <Money
                        value={item.amount}
                        currency={item.currency}
                        className="text-body font-bold text-fg"
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <section className="mb-8">
        <h2 className="text-title font-bold text-fg mb-4 flex items-center gap-2">
          <Heart className="size-5 text-brand-strong" aria-hidden="true" />
          {t("creatorHome.recentSupports")}
        </h2>
        {recentTransactions.length === 0 ? (
          <EmptyState
            title={t("creatorHome.noSupportsYet")}
            description={t("creatorHome.noSupportsBody")}
            action={
              <Button variant="primary" onClick={shareCreatorLink}>
                {t("creatorHome.shareLink")}
              </Button>
            }
          />
        ) : (
          <div className="space-y-2">
            {recentTransactions.map((tx) => {
              const relativeTime = formatSupportRelativeTime(tx.createdAt);
              const statusBadge = getTransactionStatusBadge(tx.status);
              const subtitleParts: string[] = [];
              if (tx.detail) {
                subtitleParts.push(tx.detail);
              } else if (tx.type === "support" || tx.type === "gift") {
                subtitleParts.push(
                  tx.anonymous
                    ? t("creatorHome.anonymousLabel")
                    : t("creatorHome.supportedYou"),
                );
              } else {
                subtitleParts.push(getTransactionTypeLabel(tx.type));
              }
              if (relativeTime) {
                subtitleParts.push(relativeTime);
              }

              return (
                <Card key={tx.id} className="p-3 flex items-center gap-3">
                  <Avatar
                    src={tx.anonymous ? null : undefined}
                    name={tx.name}
                    size="sm"
                    className="shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="text-body font-semibold text-fg truncate">
                        {tx.name}
                      </p>
                      <Badge tone={getTransactionTypeTone(tx.type)}>
                        {getTransactionTypeLabel(tx.type)}
                      </Badge>
                      {statusBadge && (
                        <Badge tone={statusBadge.tone}>{statusBadge.label}</Badge>
                      )}
                    </div>
                    <p className="text-caption text-muted-fg truncate">
                      {subtitleParts.join(" · ")}
                    </p>
                  </div>
                  <Money
                    value={tx.amount}
                    currency={tx.currency}
                    className={cn(
                      "font-bold shrink-0",
                      isSuccessfulTransactionStatus(tx.status) ? "text-fg" : "text-muted-fg",
                    )}
                  />
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <h2 className="text-title font-bold text-fg mb-4">
          {t("creatorHome.nextSteps")}
        </h2>
        <div className="space-y-2">
          {[
            {
              label: t("creatorHome.addPost"),
              hint: t("creatorHome.addPostHint"),
              href: "/creator/content",
              icon: <FileText className="size-5" aria-hidden="true" />,
            },
            {
              label: t("creatorHome.shareLink"),
              hint: t("creatorHome.shareLinkHint"),
              href: "#",
              icon: <Share2 className="size-5" aria-hidden="true" />,
              onClick: shareCreatorLink,
            },
            {
              label: t("creatorHome.verify"),
              hint: t("creatorHome.verifyHint"),
              href: "/creator/settings?tab=verification",
              icon: <AlertCircle className="size-5" aria-hidden="true" />,
            },
          ].map((action) => {
            const isShare = action.href === "#";
            const content = (
              <>
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-strong/10 text-brand-strong">
                    {action.icon}
                  </span>
                  <div className="min-w-0">
                    <p className="text-body font-semibold text-fg">{action.label}</p>
                    <p className="text-caption text-muted-fg">{action.hint}</p>
                  </div>
                </div>
                <ChevronRight
                  className="size-4 shrink-0 text-muted-fg"
                  aria-hidden="true"
                />
              </>
            );
            return (
              <Card key={action.label} className="p-3">
                {isShare ? (
                  <Button
                    variant="ghost"
                    size="md"
                    onClick={action.onClick}
                    className="w-full justify-between gap-3 text-left"
                  >
                    {content}
                  </Button>
                ) : (
                  <Link
                    href={action.href}
                    className={buttonClasses({
                      variant: "ghost",
                      size: "md",
                      className: "w-full justify-between gap-3 text-left",
                    })}
                  >
                    {content}
                  </Link>
                )}
              </Card>
            );
          })}
        </div>
      </section>

      <section className="mt-8">
        <h2 className="text-title font-bold text-fg mb-4">
          {t("creatorHome.setupChecklist")}
        </h2>
        <Card className="p-4 space-y-3">
          {[
            {
              key: "photo",
              label: t("creatorHome.checkPhoto"),
              done: Boolean(creator?.profilePicture),
              href: "/onboarding",
            },
            {
              key: "bio",
              label: t("creatorHome.checkBio"),
              done: Boolean(creator?.bio),
              href: "/onboarding",
            },
            {
              key: "payout",
              label: t("creatorHome.checkPayout"),
              done: Boolean(creator?.payoutNumber),
              href: "/onboarding",
            },
            {
              key: "verify",
              label: t("creatorHome.checkVerify"),
              done: Boolean(creator?.verified),
              href: "/creator/settings?tab=verification",
            },
          ].map((item) => (
            <div key={item.key} className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full",
                    item.done
                      ? "bg-success-bg text-success"
                      : "bg-surface-raised text-muted-fg",
                  )}
                  aria-hidden="true"
                >
                  {item.done ? <Check className="size-4" aria-hidden="true" /> : null}
                </span>
                <span className="text-body font-semibold text-fg truncate">
                  {item.label}
                </span>
              </div>
              <Badge tone={item.done ? "success" : "neutral"} className="shrink-0">
                {item.done ? t("creatorHome.checkDone") : t("creatorHome.checkTodo")}
              </Badge>
            </div>
          ))}
        </Card>
      </section>
    </div>
  );
}
