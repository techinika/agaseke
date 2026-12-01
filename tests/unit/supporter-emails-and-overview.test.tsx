import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { countUniqueSupporters } from "@/features/creator-page/supporterCount";
import { CreatorHeader } from "@/features/creator-page/components/CreatorHeader";
import {
  computeEarningsBreakdown,
  isSuccessfulOrUnsetStatus,
  isSuccessfulTransactionStatus,
} from "@/lib/payouts/earningsBreakdown";
import { buildRecentTransactions } from "@/features/creator-home/api";
import * as useCreatorHomeModule from "@/features/creator-home/hooks/useCreatorHome";
import { CreatorHome } from "@/features/creator-home/CreatorHome";
import type { Creator } from "@/types/creator";

vi.mock("jose", () => ({
  importPKCS8: vi.fn(async () => ({})),
  SignJWT: class {
    setProtectedHeader() {
      return this;
    }
    async sign() {
      return "mock.jwt.token";
    }
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/creator",
}));

vi.mock("@/components/ui/MediaImage", () => ({
  MediaImage: ({ alt, src }: { alt: string; src: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} />
  ),
}));

interface WorkerEmailServiceLike {
  purpose: string;
  resolveRecipients: (
    data: Record<string, unknown>,
    env: Record<string, unknown>,
  ) => Promise<{
    to: string | string[];
    recipientMeta?: Record<string, { name?: string; handle?: string }>;
  }>;
  resolveSender?: (
    data: Record<string, unknown>,
    env: Record<string, unknown>,
  ) => Promise<string | undefined>;
  buildSubject: (data: Record<string, unknown>) => string;
  buildTemplateData: (
    data: Record<string, unknown>,
    env: Record<string, unknown>,
  ) => Promise<{
    headerColor: string;
    headerTitle: string;
    whiteLabel?: boolean;
    brandName?: string;
    brandLogoUrl?: string;
    title: string;
    body: string;
    ctaText?: string;
    ctaUrl?: string;
    footerNote?: string;
  }>;
}

describe("unique supporter count on public profile", () => {
  it("deduplicates repeat supports across supporterUids, supportedCreators, and communitySubscriptions", () => {
    const count = countUniqueSupporters({
      supporterUids: {
        "uid-1": true,
        "uid-2": true,
        anonymous: true,
      },
      supportedRows: [
        { id: "s1", supporterId: "uid-1", supporterEmail: "alice@example.com" },
        { id: "s2", supporterId: "uid-1", supporterEmail: "alice@example.com" },
        { id: "s3", supporterId: "anonymous", supporterEmail: "guest@example.com" },
        { id: "s4", supporterId: "anonymous", supporterEmail: "GUEST@example.com" },
        { id: "s5", supporterPhoneNumber: "+250788123456" },
        { id: "s6", supporterPhoneNumber: "0788123456" },
      ],
      communitySubscriptions: [
        { id: "c1", userId: "uid-2", userEmail: "bob@example.com", status: "active" },
        { id: "c2", userId: "uid-3", userEmail: "carol@example.com", status: "active" },
        { id: "c3", userId: "uid-4", userEmail: "pending@example.com", status: "pending" },
      ],
    });

    // Unique people: uid-1, uid-2, guest@example.com, phone:788123456, uid-3
    expect(count).toBe(5);
  });

  it("renders unique supporter count cleanly under creator handle in CreatorHeader", () => {
    const { rerender } = render(
      <CreatorHeader
        displayName="Aline Studio"
        handle="aline"
        bio="Writer and illustrator"
        verified
        socials={{}}
        isLoggedIn={false}
        supporterCount={1}
        onShare={vi.fn()}
        onSupport={vi.fn()}
      />,
    );

    expect(screen.getByText("@aline")).toBeInTheDocument();
    expect(screen.getByText("1 supporter")).toBeInTheDocument();

    rerender(
      <CreatorHeader
        displayName="Aline Studio"
        handle="aline"
        bio="Writer and illustrator"
        verified
        socials={{}}
        isLoggedIn={false}
        supporterCount={24}
        onShare={vi.fn()}
        onSupport={vi.fn()}
      />,
    );

    expect(screen.getByText("24 supporters")).toBeInTheDocument();
  });
});

describe("white-label creator emails & full-article newsletters", () => {
  it("sanitizes SES From display names and restricts creator sender domains", async () => {
    const sesPath = new URL("../../workers/comms/src/ses.ts", import.meta.url).pathname;
    const { buildCreatorSenderAddress, normalizeCreatorHandleForEmail } = (await import(
      sesPath
    )) as {
      buildCreatorSenderAddress: (params: {
        displayName?: string | null;
        handle?: unknown;
        domain: "comms.agaseke.me";
        fallbackFrom?: string;
      }) => string | undefined;
      normalizeCreatorHandleForEmail: (raw: unknown) => string | null;
    };

    expect(normalizeCreatorHandleForEmail("@Aline_Art")).toBe("aline_art");
    expect(normalizeCreatorHandleForEmail("../bad")).toBeNull();

    const sender = buildCreatorSenderAddress({
      displayName: 'Aline\r\nBcc: evil@attacker.com "Studio" <x>',
      handle: "@aline_art",
      domain: "comms.agaseke.me",
    });
    expect(sender).toBe("Aline Bcc: evil@attacker.com Studio x <aline_art@comms.agaseke.me>");
    expect(sender).not.toMatch(/[\r\n]/);

    const blockedDomain = buildCreatorSenderAddress({
      displayName: "Aline",
      handle: "aline",
      domain: "mail.agaseke.me" as "comms.agaseke.me",
      fallbackFrom: "Agaseke <hello@agaseke.me>",
    });
    expect(blockedDomain).toBe("Agaseke <hello@agaseke.me>");
  });

  it("splits published articles near 50% midpoint with a support CTA and renders full white-label newsletter", async () => {
    const contentHtmlPath = new URL(
      "../../workers/comms/src/services/contentHtml.ts",
      import.meta.url,
    ).pathname;
    const contentPath = new URL(
      "../../workers/comms/src/services/content.ts",
      import.meta.url,
    ).pathname;
    const templatePath = new URL("../../workers/comms/src/template.ts", import.meta.url).pathname;

    const { insertMidArticleSupportCta } = (await import(contentHtmlPath)) as {
      insertMidArticleSupportCta: (params: {
        html: string;
        creatorName: string;
        creatorHandle: string;
        appUrl: string;
      }) => string;
    };
    const { contentNew } = (await import(contentPath)) as {
      contentNew: WorkerEmailServiceLike;
    };
    const { renderEmailHtml, renderEmailText } = (await import(templatePath)) as {
      renderEmailHtml: (
        data: Record<string, unknown>,
        appUrl: string,
        assetsUrl: string,
      ) => string;
      renderEmailText: (
        body: string,
        appUrl: string,
        options?: { whiteLabel?: boolean; footerNote?: string },
      ) => string;
    };

    const articleHtml = [
      "<p>First paragraph introducing the story with enough details to balance length.</p>",
      "<p>Second paragraph expanding on the background and field notes from Kigali.</p>",
      "<p>Third paragraph sharing the main insight and turning point of the piece.</p>",
      "<p>Fourth paragraph wrapping up the conclusion and looking ahead to next week.</p>",
    ].join("");

    const withCta = insertMidArticleSupportCta({
      html: articleHtml,
      creatorName: "Aline Studio",
      creatorHandle: "aline",
      appUrl: "https://agaseke.me",
    });

    const p2Idx = withCta.indexOf("Second paragraph");
    const ctaIdx = withCta.indexOf("data-agaseke-mid-support-cta");
    const p3Idx = withCta.indexOf("Third paragraph");
    expect(p2Idx).toBeGreaterThan(-1);
    expect(ctaIdx).toBeGreaterThan(p2Idx);
    expect(p3Idx).toBeGreaterThan(ctaIdx);
    expect(withCta).toContain('href="https://agaseke.me/aline"');
    expect(withCta).toContain("Support Aline Studio");

    const sender = await contentNew.resolveSender?.(
      { creatorHandle: "aline", emailBrandName: "Aline Studio" },
      {},
    );
    expect(sender).toBe("Aline Studio <aline@comms.agaseke.me>");

    const tpl = await contentNew.buildTemplateData(
      {
        creatorHandle: "aline",
        emailBrandName: "Aline Studio",
        creatorLogoUrl: "https://assets.agaseke.me/aline/avatar.png",
        contentKind: "article",
        contentTitle: "Design Notes from Kigali",
        contentSlug: "design-notes-from-kigali",
        coverUrl: "https://assets.agaseke.me/aline/cover.jpg",
        htmlContent: articleHtml,
        appUrl: "https://agaseke.me",
      },
      { APP_URL: "https://agaseke.me" },
    );

    expect(tpl.whiteLabel).toBe(true);
    expect(tpl.brandName).toBe("Aline Studio");
    expect(tpl.brandLogoUrl).toBe("https://assets.agaseke.me/aline/avatar.png");
    expect(tpl.body).toContain("https://assets.agaseke.me/aline/cover.jpg");
    expect(tpl.body).toContain("First paragraph introducing");
    expect(tpl.body).toContain("Fourth paragraph wrapping up");
    expect(tpl.body).toContain("data-agaseke-mid-support-cta");
    expect(tpl.ctaUrl).toBe("https://agaseke.me/articles/design-notes-from-kigali");

    const fullHtml = renderEmailHtml(tpl, "https://agaseke.me", "https://assets.agaseke.me");
    expect(fullHtml).toContain("https://assets.agaseke.me/aline/avatar.png");
    expect(fullHtml).toContain("Aline Studio");
    expect(fullHtml).toContain(
      "You are receiving this email because you supported Aline Studio.",
    );
    expect(fullHtml).toContain("Sent via Agaseke");
    expect(fullHtml).not.toContain("All rights reserved.");

    const plainText = renderEmailText(tpl.body, "https://agaseke.me", {
      whiteLabel: true,
      footerNote: tpl.footerNote,
    });
    expect(plainText).toContain(
      "You are receiving this email because you supported Aline Studio.",
    );
    expect(plainText).toContain("Sent via Agaseke");
  });

  it("sends custom supporter thank-you emails, gatherings, and creator broadcasts via @comms.agaseke.me with recipient disclosure", async () => {
    const supportPath = new URL(
      "../../workers/comms/src/services/support.ts",
      import.meta.url,
    ).pathname;
    const broadcastPath = new URL(
      "../../workers/comms/src/services/broadcast.ts",
      import.meta.url,
    ).pathname;
    const gatheringPath = new URL(
      "../../workers/comms/src/services/gathering.ts",
      import.meta.url,
    ).pathname;
    const storePath = new URL(
      "../../workers/comms/src/services/store.ts",
      import.meta.url,
    ).pathname;

    const { supportThankYou } = (await import(supportPath)) as {
      supportThankYou: WorkerEmailServiceLike;
    };
    const { broadcast } = (await import(broadcastPath)) as {
      broadcast: WorkerEmailServiceLike;
    };
    const { gatheringCreated } = (await import(gatheringPath)) as {
      gatheringCreated: WorkerEmailServiceLike;
    };
    const { storeOrder } = (await import(storePath)) as {
      storeOrder: WorkerEmailServiceLike;
    };

    const thankYouSender = await supportThankYou.resolveSender?.(
      { creatorHandle: "aline", emailBrandName: "Aline Creative" },
      {},
    );
    expect(thankYouSender).toBe("Aline Creative <aline@comms.agaseke.me>");

    const thankYouRecipients = await supportThankYou.resolveRecipients(
      { supporterEmail: "fan@example.com", supporterName: "Jean Bosco" },
      {},
    );
    expect(thankYouRecipients.to).toBe("fan@example.com");

    const thankYouTpl = await supportThankYou.buildTemplateData(
      {
        creatorHandle: "aline",
        emailBrandName: "Aline Creative",
        creatorLogoUrl: "https://assets.agaseke.me/aline/logo.png",
        supporterName: "Jean Bosco",
        amount: "5,000 RWF",
        supportThankYouMessage: "Murakoze [NAME]! Your support keeps us creating.",
        appUrl: "https://agaseke.me",
      },
      { APP_URL: "https://agaseke.me" },
    );
    expect(thankYouTpl.whiteLabel).toBe(true);
    expect(thankYouTpl.brandLogoUrl).toBe("https://assets.agaseke.me/aline/logo.png");
    expect(thankYouTpl.body).toContain("Murakoze [NAME]! Your support keeps us creating.");
    expect(thankYouTpl.body).toContain("5,000 RWF");
    expect(thankYouTpl.footerNote).toBe(
      "You are receiving this email because you supported Aline Creative.",
    );

    const creatorBroadcastSender = await broadcast.resolveSender?.(
      { creatorHandle: "aline", emailBrandName: "Aline Creative" },
      {},
    );
    expect(creatorBroadcastSender).toBe("Aline Creative <aline@comms.agaseke.me>");

    const creatorBroadcastTpl = await broadcast.buildTemplateData(
      {
        creatorHandle: "aline",
        emailBrandName: "Aline Creative",
        subject: "Studio Update",
        message: "Hello supporters!",
      },
      {},
    );
    expect(creatorBroadcastTpl.footerNote).toContain(
      "You are receiving this email because you supported Aline Creative.",
    );

    const gatheringTpl = await gatheringCreated.buildTemplateData(
      {
        creatorHandle: "aline",
        creatorName: "Aline Creative",
        emailBrandName: "Aline Creative",
        gatheringId: "g1",
        gatheringTitle: "Open Studio",
        gatheringDate: "2026-12-10",
        gatheringTime: "18:00",
        gatheringLocation: "Kigali",
        appUrl: "https://agaseke.me",
      },
      { APP_URL: "https://agaseke.me" },
    );
    expect(gatheringTpl.footerNote).toContain(
      "You are receiving this email because you supported Aline Creative.",
    );

    const storeTpl = await storeOrder.buildTemplateData(
      {
        creatorHandle: "aline",
        creatorName: "Aline Creative",
        emailBrandName: "Aline Creative",
        buyerName: "Eric",
        orderId: "ord-1",
        total: 15000,
        currency: "RWF",
        appUrl: "https://agaseke.me",
      },
      { APP_URL: "https://agaseke.me" },
    );
    expect(storeTpl.footerNote).toBe(
      "You are receiving this email because you placed an order with Aline Creative.",
    );

    const adminBroadcastSender = await broadcast.resolveSender?.(
      { senderName: "Agaseke Team" },
      {},
    );
    expect(adminBroadcastSender).toBeUndefined();
  });

  it("collects unique supporter and community member emails in fetchSupporters", async () => {
    const helpersPath = new URL(
      "../../workers/comms/src/services/helpers.ts",
      import.meta.url,
    ).pathname;
    const { fetchSupporters } = (await import(helpersPath)) as {
      fetchSupporters: (
        creatorId: string,
        env: Record<string, unknown>,
        options?: { creatorHandle?: string; creatorUid?: string },
      ) => Promise<{ emails: string[]; names: Record<string, string> }>;
    };

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
          status: 200,
        });
      }
      if (url.includes(":runQuery")) {
        const body = JSON.parse(String(init?.body || "{}"));
        const collectionId = body?.structuredQuery?.from?.[0]?.collectionId;
        if (collectionId === "supportedCreators") {
          return new Response(
            JSON.stringify([
              {
                document: {
                  fields: {
                    supporterEmail: { stringValue: "Alice@Example.com" },
                    supporterName: { stringValue: "Alice" },
                  },
                },
              },
            ]),
            { status: 200 },
          );
        }
        if (collectionId === "communitySubscriptions") {
          return new Response(
            JSON.stringify([
              {
                document: {
                  fields: {
                    userEmail: { stringValue: "alice@example.com" },
                    userName: { stringValue: "Alice Duplicate" },
                    status: { stringValue: "active" },
                  },
                },
              },
              {
                document: {
                  fields: {
                    userEmail: { stringValue: "member@example.com" },
                    userName: { stringValue: "Community Member" },
                    status: { stringValue: "active" },
                  },
                },
              },
            ]),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await fetchSupporters(
        "aline",
        {
          FIREBASE_PROJECT_ID: "agaseke-test",
          FIREBASE_CLIENT_EMAIL: "svc@test.iam.gserviceaccount.com",
          FIREBASE_PRIVATE_KEY: "test-private-key",
        },
        { creatorHandle: "aline", creatorUid: "uid-creator" },
      );

      expect(res.emails).toEqual(["Alice@Example.com", "member@example.com"]);
      expect(res.names["member@example.com"]).toBe("Community Member");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("community earnings breakdown & multi-type recent transactions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("computes itemized earnings breakdown including community subscriptions without double counting", () => {
    const breakdown = computeEarningsBreakdown({
      incomeDocs: [
        {
          id: "inc-1",
          reason: "community_subscription",
          amount: 12000,
          currency: "RWF",
          txRef: "tx-comm-1",
        },
        {
          id: "inc-2",
          reason: "support",
          amount: 4500,
          currency: "RWF",
          txRef: "tx-sup-1",
        },
      ],
      transactionDocs: [
        // Duplicate of inc-1 via txRef: must not double count
        {
          id: "tx-comm-1",
          ref: "tx-comm-1",
          type: "community",
          status: "successful",
          creatorEarnings: 12000,
          currency: "RWF",
        },
        // Community tx missing from creatorIncome: must be counted
        {
          id: "tx-comm-2",
          ref: "tx-comm-2",
          type: "community",
          status: "successful",
          creatorEarnings: 25,
          currency: "USD",
        },
        // Store order
        {
          id: "tx-store-1",
          ref: "tx-store-1",
          type: "store",
          status: "paid",
          creatorEarnings: 18000,
          currency: "RWF",
        },
        // Failed transaction: ignored
        {
          id: "tx-fail",
          ref: "tx-fail",
          type: "community",
          status: "failed",
          creatorEarnings: 99999,
          currency: "RWF",
        },
      ],
    });

    expect(breakdown.communityByCurrency).toEqual({ RWF: 12000, USD: 25 });
    expect(breakdown.bySource.support).toEqual({ RWF: 4500 });
    expect(breakdown.bySource.store).toEqual({ RWF: 18000 });
    expect(breakdown.sources.map((s) => s.source)).toEqual(["community", "support", "store"]);
  });

  it("merges all transaction types and legacy supportedCreators into recent transactions sorted newest-first", () => {
    const recent = buildRecentTransactions({
      transactionDocs: [
        {
          id: "tx-1",
          ref: "tx-1",
          type: "community",
          memberName: "Diane",
          communityTierName: "Gold Circle",
          amount: 10000,
          currency: "RWF",
          status: "successful",
          createdAt: "2026-11-28T10:00:00.000Z",
        },
        {
          id: "tx-2",
          ref: "tx-2",
          type: "store",
          buyerName: "Eric",
          productName: "Art Print",
          amount: 15000,
          currency: "RWF",
          status: "pending",
          createdAt: "2026-11-29T08:00:00.000Z",
        },
        {
          id: "tx-3",
          ref: "tx-3",
          type: "support",
          amount: 3000,
          currency: "RWF",
          status: "successful",
          createdAt: "2026-11-27T08:00:00.000Z",
        },
      ],
      supportDocs: [
        // Matches tx-3 via txRef -> enriches supporterName without duplicating
        {
          id: "sup-3",
          txRef: "tx-3",
          supporterName: "Claudine",
          amount: 3000,
          currency: "RWF",
          createdAt: "2026-11-27T08:00:00.000Z",
        },
        // Legacy support doc without a transaction record -> still included
        {
          id: "sup-legacy",
          supporterName: "Jean Bosco",
          amount: 5000,
          currency: "RWF",
          createdAt: "2026-11-26T08:00:00.000Z",
        },
      ],
    });

    expect(recent.map((r) => r.id)).toEqual(["tx-2", "tx-1", "tx-3", "sup-legacy"]);
    expect(recent[0]).toMatchObject({
      type: "store",
      name: "Eric",
      detail: "Art Print",
      status: "pending",
    });
    expect(recent[1]).toMatchObject({
      type: "community",
      name: "Diane",
      detail: "Gold Circle",
      status: "successful",
    });
    expect(recent[2]).toMatchObject({
      type: "support",
      name: "Claudine",
    });
    expect(recent[3]).toMatchObject({
      type: "support",
      name: "Jean Bosco",
    });
  });

  it("renders Community subscription earnings and all-type Recent transactions in CreatorHome", () => {
    vi.spyOn(useCreatorHomeModule, "useCreatorHome").mockReturnValue({
      creator: {
        uid: "u1",
        handle: "aline",
        name: "Aline Creator",
        verified: true,
        currency: "RWF",
        location: "Rwanda",
        communityEnabled: true,
      } as Creator,
      stats: {
        currency: "RWF",
        pending: 5000,
        totalEarnings: 42000,
        supporters: 8,
        hasPayout: false,
        perCurrencyBalances: [
          {
            currency: "RWF",
            earnings: 42000,
            pending: 5000,
            threshold: 10000,
          },
        ],
        earningsBreakdown: {
          bySource: {
            community: { RWF: 12000 },
            support: { RWF: 15000 },
            store: { RWF: 15000 },
            booking: {},
            gathering: {},
            referral: {},
            other: {},
          },
          communityByCurrency: { RWF: 12000 },
          sources: [
            { source: "community", amounts: [{ currency: "RWF", amount: 12000 }] },
            { source: "support", amounts: [{ currency: "RWF", amount: 15000 }] },
            { source: "store", amounts: [{ currency: "RWF", amount: 15000 }] },
          ],
        },
      },
      supports: [],
      transactions: [
        {
          id: "tx-c1",
          type: "community",
          name: "Diane",
          detail: "Gold Circle",
          amount: 12000,
          currency: "RWF",
          status: "successful",
          createdAt: new Date().toISOString(),
        },
        {
          id: "tx-s1",
          type: "store",
          name: "Eric",
          detail: "Signed Poster",
          amount: 15000,
          currency: "RWF",
          status: "pending",
          createdAt: new Date().toISOString(),
        },
      ],
      loading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<CreatorHome />);

    expect(screen.getByText(/Includes 12,000 RWF from Community/i)).toBeInTheDocument();
    expect(screen.getByText("Earnings by source")).toBeInTheDocument();
    expect(screen.getByText("Community subscriptions")).toBeInTheDocument();
    expect(screen.getByText("Recent transactions")).toBeInTheDocument();
    expect(screen.getByText("Diane")).toBeInTheDocument();
    expect(screen.getByText("Eric")).toBeInTheDocument();
    expect(screen.getByText("Store")).toBeInTheDocument();
    expect(screen.getByText("Pending")).toBeInTheDocument();
  });

  it("excludes pending, failed, cancelled, reversed, and unset-status transactions from earnings", () => {
    const breakdown = computeEarningsBreakdown({
      incomeDocs: [
        {
          id: "inc-store",
          reason: "product_sale",
          amount: 9000,
          currency: "RWF",
          txRef: "tx-store-ok",
        },
        {
          id: "inc-gath",
          reason: "gathering_ticket",
          amount: 7200,
          currency: "RWF",
          txRef: "tx-gath-ok",
        },
        {
          id: "inc-book",
          reason: "booking_payment",
          amount: 18000,
          currency: "RWF",
          txRef: "tx-book-ok",
        },
        {
          id: "inc-reversed",
          reason: "support",
          amount: 50000,
          currency: "RWF",
          status: "reversed",
          txRef: "tx-rev-1",
        },
        {
          id: "inc-linked-failed",
          reason: "support",
          amount: 40000,
          currency: "RWF",
          txRef: "tx-linked-fail",
        },
      ],
      transactionDocs: [
        {
          id: "tx-linked-fail",
          ref: "tx-linked-fail",
          type: "support",
          status: "failed",
          creatorEarnings: 40000,
          currency: "RWF",
        },
        {
          id: "tx-pending",
          ref: "tx-pending",
          type: "support",
          status: "pending",
          creatorEarnings: 12000,
          currency: "RWF",
        },
        {
          id: "tx-cancelled",
          ref: "tx-cancelled",
          type: "store",
          status: "cancelled",
          creatorEarnings: 15000,
          currency: "RWF",
        },
        {
          id: "tx-no-status",
          ref: "tx-no-status",
          type: "support",
          creatorEarnings: 8000,
          currency: "RWF",
        },
      ],
    });

    expect(breakdown.bySource.store).toEqual({ RWF: 9000 });
    expect(breakdown.bySource.gathering).toEqual({ RWF: 7200 });
    expect(breakdown.bySource.booking).toEqual({ RWF: 18000 });
    expect(breakdown.bySource.support).toEqual({});

    expect(isSuccessfulTransactionStatus("successful")).toBe(true);
    expect(isSuccessfulTransactionStatus("paid")).toBe(true);
    expect(isSuccessfulTransactionStatus("completed")).toBe(true);
    expect(isSuccessfulTransactionStatus("pending")).toBe(false);
    expect(isSuccessfulTransactionStatus("failed")).toBe(false);
    expect(isSuccessfulTransactionStatus(undefined)).toBe(false);

    expect(isSuccessfulOrUnsetStatus(undefined)).toBe(true);
    expect(isSuccessfulOrUnsetStatus("completed")).toBe(true);
    expect(isSuccessfulOrUnsetStatus("cancelled")).toBe(false);
    expect(isSuccessfulOrUnsetStatus("pending")).toBe(false);
  });

  it("caps recent transactions on creator space to the 10 most recent items", () => {
    const manyTransactions = Array.from({ length: 14 }, (_, i) => ({
      id: `tx-${i + 1}`,
      ref: `tx-${i + 1}`,
      type: "support",
      supporterName: `Supporter ${i + 1}`,
      amount: 1000 * (i + 1),
      currency: "RWF",
      status: i % 3 === 0 ? "pending" : "successful",
      createdAt: new Date(Date.UTC(2026, 10, i + 1)).toISOString(),
    }));

    const capped = buildRecentTransactions({
      transactionDocs: manyTransactions,
      supportDocs: [],
      limitCount: 25,
    });
    expect(capped).toHaveLength(10);
    expect(capped[0].id).toBe("tx-14");
    expect(capped[9].id).toBe("tx-5");

    const missingStatus = buildRecentTransactions({
      transactionDocs: [
        {
          id: "tx-unset",
          ref: "tx-unset",
          type: "support",
          supporterName: "No Status",
          amount: 2000,
          currency: "RWF",
          createdAt: "2026-11-29T10:00:00.000Z",
        },
      ],
      supportDocs: [],
    });
    expect(missingStatus[0].status).toBe("pending");

    vi.spyOn(useCreatorHomeModule, "useCreatorHome").mockReturnValue({
      creator: {
        uid: "u1",
        handle: "aline",
        name: "Aline Creator",
        verified: true,
        currency: "RWF",
        location: "Rwanda",
      } as Creator,
      stats: {
        currency: "RWF",
        pending: 0,
        totalEarnings: 0,
        supporters: 14,
        hasPayout: false,
        perCurrencyBalances: [{ currency: "RWF", earnings: 0, pending: 0, threshold: 10000 }],
      },
      supports: [],
      transactions: Array.from({ length: 14 }, (_, i) => ({
        id: `row-${i + 1}`,
        type: "support" as const,
        name: `SupporterRow ${i + 1}`,
        amount: 1000,
        currency: "RWF",
        status: "successful",
        createdAt: new Date().toISOString(),
      })),
      loading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<CreatorHome />);
    expect(screen.getByText("SupporterRow 1")).toBeInTheDocument();
    expect(screen.getByText("SupporterRow 10")).toBeInTheDocument();
    expect(screen.queryByText("SupporterRow 11")).not.toBeInTheDocument();
    expect(screen.queryByText("SupporterRow 14")).not.toBeInTheDocument();
  });
});
