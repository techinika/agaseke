"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { buttonClasses } from "@/components/ui/Button";
import { t } from "@/lib/i18n";
import type {
  CreatorPageCreator,
  CreatorPageHighlight,
  CreatorPagePartner,
} from "../types";
import { CreatorHeader } from "./CreatorHeader";
import { CreatorShareSheet } from "./CreatorShareSheet";
import { CreatorSupportBar } from "./CreatorSupportBar";
import { PartnerSection } from "./PartnerSection";

export interface CreatorPageViewProps {
  creator: CreatorPageCreator;
  displayName: string;
  handle: string;
  bio: string;
  photoURL?: string | null;
  socials: Record<string, string | null | undefined>;
  partners: CreatorPagePartner[];
  highlights?: CreatorPageHighlight[];
  tabs: TabItem[];
  activeTab: string;
  onTabChange: (id: string) => void;
  onSupport: () => void;
  onShare: () => void;
  shareOpen: boolean;
  onCloseShare: () => void;
  isLoggedIn: boolean;
  isCommunityMember?: boolean;
  supporterCount?: number;
  showCreateBanner: boolean;
  children: ReactNode;
}

const HIGHLIGHT_KIND_LABEL: Record<CreatorPageHighlight["kind"], string> = {
  store: "Store",
  gathering: "Event",
  giveaway: "Giveaway",
};

export function CreatorPageView({
  creator,
  displayName,
  handle,
  bio,
  photoURL,
  socials,
  partners,
  highlights = [],
  tabs,
  activeTab,
  onTabChange,
  onSupport,
  onShare,
  shareOpen,
  onCloseShare,
  isLoggedIn,
  isCommunityMember = false,
  supporterCount,
  showCreateBanner,
  children,
}: CreatorPageViewProps) {
  const firstName = displayName.split(" ")[0] || displayName;
  const activeLabel = tabs.find((tab) => tab.id === activeTab)?.label;
  const createHref = isLoggedIn
    ? `/onboarding?referral=${handle}`
    : `/login?referral=${handle}&redirect=${encodeURIComponent(`/${handle}`)}`;
  const sectionLinks = tabs
    .filter((tab) => tab.id !== "community" && tab.id !== "message")
    .map((tab) => ({
      id: tab.id,
      label: tab.label,
      href: `/${handle}?tab=${tab.id}`,
    }));

  return (
    <div className="creator-page-shell min-h-dvh bg-canvas pb-28 text-fg md:pb-8">
      <CreatorHeader
        displayName={displayName}
        handle={handle}
        bio={bio}
        photoURL={photoURL}
        bannerURL={creator.bannerURL}
        verified={creator.verified}
        socials={socials}
        isLoggedIn={isLoggedIn}
        communityEnabled={creator.communityEnabled === true}
        isCommunityMember={isCommunityMember}
        supporterCount={supporterCount}
        bookingEnabled={creator.bookingEnabled === true}
        onShare={onShare}
        onSupport={onSupport}
      />

      <div className="mx-auto mt-6 max-w-2xl px-4">
        <Tabs
          items={tabs}
          value={activeTab}
          onChange={onTabChange}
          ariaLabel={t("nav.content")}
        />
      </div>

      <main
        role="tabpanel"
        aria-label={activeLabel ?? t("nav.content")}
        className="mx-auto max-w-2xl px-4 py-6"
      >
        {children}
      </main>

      {(highlights.length > 0 || sectionLinks.length > 0) && (
        <section
          aria-label={`More from ${displayName}`}
          className="mx-auto max-w-2xl px-4 pb-6"
        >
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-label font-bold text-fg">
                Explore {firstName}&apos;s space
              </h2>
              {sectionLinks.length > 0 && (
                <nav aria-label={`${displayName} sections`} className="flex flex-wrap gap-3">
                  {sectionLinks.map((section) => (
                    <Link
                      key={section.id}
                      href={section.href}
                      onClick={() => onTabChange(section.id)}
                      className="text-caption font-semibold text-brand-strong hover:underline"
                    >
                      {section.label}
                    </Link>
                  ))}
                </nav>
              )}
            </div>
            {highlights.length > 0 && (
              <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                {highlights.map((item) => (
                  <li key={`${item.kind}-${item.id}`}>
                    <Link
                      href={item.href}
                      className="flex min-h-11 items-center justify-between gap-2 rounded-control border border-line bg-surface-sunken px-3 py-2 text-label font-medium text-fg transition-colors hover:border-line-strong hover:bg-surface-raised"
                    >
                      <span className="truncate">{item.title}</span>
                      <span className="shrink-0 text-caption font-semibold text-muted-fg">
                        {HIGHLIGHT_KIND_LABEL[item.kind]}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      )}

      <PartnerSection partners={partners} />

      {showCreateBanner && (
        <div className="mx-auto max-w-2xl px-4 pb-8">
          <Card className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-bold text-fg">{t("creator.createTitle")}</p>
              <p className="mt-1 text-label text-muted-fg">{t("creator.createBody")}</p>
            </div>
            <Link
              href={createHref}
              className={buttonClasses({ variant: "primary", size: "md" })}
            >
              {t("creator.createCta")}
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </Card>
        </div>
      )}

      <CreatorSupportBar firstName={firstName} onSupport={onSupport} />

      <CreatorShareSheet
        open={shareOpen}
        onClose={onCloseShare}
        displayName={displayName}
        handle={handle}
      />
    </div>
  );
}
