import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import CreatorSchema from "@/components/seo/CreatorSchema";
import EventSchema from "@/components/seo/EventSchema";
import GiveawaySchema from "@/components/seo/GiveawaySchema";
import ProductSchema from "@/components/seo/ProductSchema";
import {
  getCreatorProfileSchema,
  getGiveawaySchema,
  getOrganizationSchema,
  getProductSchema,
} from "@/lib/schemas";
import {
  clampDescription,
  creatorOwnsDocument,
  parseEventDateIso,
  toValidDate,
} from "@/lib/seo";

function extractJsonLdScripts(container: HTMLElement): Array<Record<string, unknown>> {
  return Array.from(
    container.querySelectorAll('script[type="application/ld+json"]'),
  ).map((el) => JSON.parse(el.textContent || "{}") as Record<string, unknown>);
}

describe("SEO utilities", () => {
  it("clamps HTML descriptions cleanly within maxLength", () => {
    const html = `<p>Hello   <strong>world</strong>! ${"word ".repeat(50)}</p>`;
    const clamped = clampDescription(html, "Fallback", 158);
    expect(clamped).not.toContain("<");
    expect(clamped.length).toBeLessThanOrEqual(158);
    expect(clamped.endsWith("…")).toBe(true);
    expect(clampDescription("   ", "Fallback text")).toBe("Fallback text");
  });

  it("validates creator document ownership across handle and uid", () => {
    const creator = { uid: "uid-123", handle: "aline" };
    expect(creatorOwnsDocument({ creatorId: "aline" }, creator, "aline")).toBe(true);
    expect(creatorOwnsDocument({ creatorId: "uid-123" }, creator, "aline")).toBe(true);
    expect(creatorOwnsDocument({ creatorUid: "uid-123" }, creator, "aline")).toBe(true);
    expect(creatorOwnsDocument({ creatorId: "bob" }, creator, "aline")).toBe(false);
    expect(creatorOwnsDocument(null, creator, "aline")).toBe(false);
  });

  it("parses event and giveaway dates safely without throwing on malformed input", () => {
    expect(parseEventDateIso("2026-12-15", "18:30")).toMatch(/^2026-12-15T/);
    expect(parseEventDateIso("not-a-date", "bad-time")).toBeUndefined();
    expect(toValidDate({ toDate: () => new Date("2026-12-01T00:00:00Z") })).toBeInstanceOf(
      Date,
    );
    expect(toValidDate("not-valid")).toBeUndefined();
  });
});

describe("Schema.org JSON-LD builders", () => {
  it("includes @type Organization in getOrganizationSchema", () => {
    const org = getOrganizationSchema();
    expect(org["@type"]).toBe("Organization");
    expect(org.name).toBe("Agaseke");
  });

  it("omits fake aggregateRating and normalizes social links in getCreatorProfileSchema", () => {
    const schema = getCreatorProfileSchema(
      "aline",
      "Aline",
      "Artist in Kigali",
      "https://example.com/aline.png",
      true,
      {
        twitter: "aline_rw",
        linkedin: "https://linkedin.com/in/aline",
        youtube: "https://youtube.com/@aline",
        web: "aline.rw",
      },
      1250,
    ) as Record<string, unknown>;

    expect(schema["@type"]).toBe("Person");
    expect(schema).not.toHaveProperty("aggregateRating");
    expect(schema.sameAs).toEqual([
      "https://x.com/aline_rw",
      "https://linkedin.com/in/aline",
      "https://youtube.com/@aline",
      "https://aline.rw",
    ]);
    expect(schema.interactionStatistic).toEqual({
      "@type": "InteractionCounter",
      interactionType: "https://schema.org/WatchAction",
      userInteractionCount: 1250,
    });
  });

  it("emits InStock or OutOfStock accurately in getProductSchema", () => {
    const inStock = getProductSchema(
      "Zine",
      "Art zine",
      5000,
      "RWF",
      "https://example.com/z.png",
      "Aline",
      "/aline/store/p1",
      true,
    );
    const outOfStock = getProductSchema(
      "Zine",
      "Art zine",
      5000,
      "RWF",
      "https://example.com/z.png",
      "Aline",
      "/aline/store/p1",
      false,
    );

    expect(inStock.offers.availability).toBe("https://schema.org/InStock");
    expect(outOfStock.offers.availability).toBe("https://schema.org/OutOfStock");
  });

  it("uses valid Schema.org Event for giveaways without fabricating endDate", () => {
    const schema = getGiveawaySchema(
      "Holiday Giveaway",
      "Win a merch bundle",
      "Aline",
      "/aline",
      new Date("2026-12-01T00:00:00Z"),
      undefined,
      50000,
      "RWF",
      "https://example.com/g.png",
      "/aline/giveaways/g1",
    );

    expect(schema["@type"]).toBe("Event");
    expect(schema.startDate).toBe("2026-12-01T00:00:00.000Z");
    expect(schema).not.toHaveProperty("endDate");
    expect(schema.offers["@type"]).toBe("Offer");
    expect(schema.offers.price).toBe(0);
  });
});

describe("SEO schema React components", () => {
  it("renders Person + BreadcrumbList from CreatorSchema", () => {
    const { container } = render(
      <CreatorSchema
        handle="aline"
        creator={{
          uid: "u1",
          name: "Aline",
          verified: true,
          socials: { linkedin: "https://linkedin.com/in/aline" },
        }}
      />,
    );
    const schemas = extractJsonLdScripts(container);
    expect(schemas.map((s) => s["@type"])).toEqual(["Person", "BreadcrumbList"]);
  });

  it("points ProductSchema, EventSchema, and GiveawaySchema breadcrumbs to valid tab URLs", () => {
    const productRender = render(
      <ProductSchema
        name="Art Print"
        description="Signed print"
        price={10000}
        currency="RWF"
        image="https://example.com/p.png"
        creatorName="Aline"
        creatorHandle="aline"
        url="/aline/store/p1"
        inStock={false}
      />,
    );
    const productSchemas = extractJsonLdScripts(productRender.container);
    const productBreadcrumbs = productSchemas[1].itemListElement as Array<{ item: string }>;
    expect(productBreadcrumbs[2].item).toMatch(/\/aline\?tab=store$/);

    const eventRender = render(
      <EventSchema
        name="Listening Party"
        description="Live showcase"
        image="https://example.com/e.png"
        url="/aline/gatherings/e1"
        organizerName="Aline Creator"
        organizerHandle="aline"
        organizerUrl="/aline"
      />,
    );
    const eventBreadcrumbs = extractJsonLdScripts(eventRender.container)[1]
      .itemListElement as Array<{ item: string }>;
    expect(eventBreadcrumbs[2].item).toMatch(/\/aline\?tab=gatherings$/);

    const giveawayRender = render(
      <GiveawaySchema
        title="Merch Drop"
        description="Win merch"
        url="/aline/giveaways/g1"
        organizerName="Aline Creator"
        organizerHandle="aline"
        organizerUrl="/aline"
      />,
    );
    const giveawaySchemas = extractJsonLdScripts(giveawayRender.container);
    expect(giveawaySchemas[0]["@type"]).toBe("Event");
    const giveawayBreadcrumbs = giveawaySchemas[1].itemListElement as Array<{
      item: string;
    }>;
    expect(giveawayBreadcrumbs[2].item).toMatch(/\/aline\?tab=giveaways$/);
  });
});
