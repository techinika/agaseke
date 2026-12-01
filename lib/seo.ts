import { Metadata } from "next";

const SITE_URL = process.env.NEXT_PUBLIC_BASE_URL || "https://agaseke.me";
const SITE_NAME = "Agaseke";
const DEFAULT_IMAGE = "/agaseke.png";

export interface SEOMetadataOptions {
  title: string;
  description: string;
  image?: string;
  url?: string;
  type?: "website" | "article" | "profile";
  publishedTime?: string;
  modifiedTime?: string;
  authors?: string[];
  tags?: string[];
  noIndex?: boolean;
  noFollow?: boolean;
}

export function clampDescription(
  raw: string | null | undefined,
  fallback: string,
  maxLength = 158,
): string {
  const cleaned = String(raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const source = cleaned || fallback.trim();
  if (source.length <= maxLength) return source;

  const sliced = source.slice(0, maxLength - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const boundary = lastSpace > maxLength * 0.6 ? sliced.slice(0, lastSpace) : sliced;
  return `${boundary.trimEnd()}…`;
}

export function creatorOwnsDocument(
  docData: Record<string, unknown> | null | undefined,
  creator: Record<string, unknown> | null | undefined,
  handle: string,
): boolean {
  if (!docData || !creator) return false;

  const expectedIds = new Set<string>(
    [
      handle,
      typeof creator.handle === "string" ? creator.handle : "",
      typeof creator.uid === "string" ? creator.uid : "",
    ].filter(Boolean),
  );

  const docOwners = [
    typeof docData.creatorId === "string" ? docData.creatorId : "",
    typeof docData.creatorUid === "string" ? docData.creatorUid : "",
    typeof docData.creatorHandle === "string" ? docData.creatorHandle : "",
  ].filter(Boolean);

  return docOwners.some((owner) => expectedIds.has(owner));
}

export function toValidDate(value: unknown): Date | undefined {
  if (!value) return undefined;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    const parsed = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }
  return undefined;
}

export function parseEventDateIso(
  date?: string | null,
  time?: string | null,
): string | undefined {
  if (!date || typeof date !== "string") return undefined;
  const trimmedDate = date.trim();
  if (!trimmedDate) return undefined;

  const trimmedTime = typeof time === "string" && time.trim() ? time.trim() : "00:00";
  const candidate = trimmedDate.includes("T")
    ? trimmedDate
    : `${trimmedDate}T${trimmedTime}`;

  const parsed = new Date(candidate);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString();
  }

  const fallback = new Date(trimmedDate);
  return Number.isNaN(fallback.getTime()) ? undefined : fallback.toISOString();
}

export function generateMetadata(options: SEOMetadataOptions): Metadata {
  const {
    title,
    description,
    image = DEFAULT_IMAGE,
    url,
    type = "website",
    publishedTime,
    modifiedTime,
    authors,
    tags,
    noIndex = false,
    noFollow = false,
  } = options;

  const fullUrl = url ? `${SITE_URL}${url}` : SITE_URL;
  const fullImage = image.startsWith("http") ? image : `${SITE_URL}${image}`;
  const ogTitle = title.includes(SITE_NAME) ? title : `${title} | ${SITE_NAME}`;

  return {
    title,
    description,
    authors: authors ? [{ name: authors.join(", ") }] : undefined,
    keywords: tags,
    alternates: {
      canonical: fullUrl,
    },
    openGraph: {
      title: ogTitle,
      description,
      url: fullUrl,
      siteName: SITE_NAME,
      images: [
        {
          url: fullImage,
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
      locale: "en_RW",
      type,
      ...(publishedTime && { publishedTime }),
      ...(modifiedTime && { modifiedTime }),
    },
    twitter: {
      card: "summary_large_image",
      title: ogTitle,
      description,
      images: [fullImage],
      site: "@Agaseke_support",
    },
    robots: {
      index: !noIndex,
      follow: !noFollow,
      googleBot: {
        index: !noIndex,
        follow: !noFollow,
        "max-video-preview": -1,
        "max-image-preview": "large",
        "max-snippet": -1,
      },
    },
  };
}

export function generateCreatorMetadata(
  creatorName: string,
  handle: string,
  bio: string,
  image: string,
): Metadata {
  const title = `${creatorName} (@${handle})`;
  const description = clampDescription(
    bio,
    `Support ${creatorName} on Agaseke. Discover posts, store products, events, and community perks.`,
  );

  return generateMetadata({
    title,
    description,
    image,
    url: `/${handle}`,
    type: "profile",
  });
}

export function generateProductMetadata(
  productName: string,
  creatorName: string,
  price: number,
  currency: string = "RWF",
  image?: string,
): Metadata {
  return generateMetadata({
    title: `${productName} — ${creatorName} Store`,
    description: clampDescription(
      `Get ${productName} from ${creatorName} on Agaseke (${price.toLocaleString()} ${currency}).`,
      `Buy ${productName} from ${creatorName} on Agaseke.`,
    ),
    image,
    type: "website",
  });
}

export function generateGiveawayMetadata(
  giveawayTitle: string,
  creatorName: string,
  description: string,
  endDate?: Date,
): Metadata {
  return generateMetadata({
    title: `${giveawayTitle} — ${creatorName} Giveaway`,
    description: clampDescription(
      description,
      `Enter to win ${giveawayTitle} by ${creatorName} on Agaseke.`,
    ),
    type: "website",
    ...(endDate && { modifiedTime: endDate.toISOString() }),
    tags: ["giveaway", "contest"],
  });
}
