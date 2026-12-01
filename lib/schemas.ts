import { baseUrl } from "@/lib/baseUrl";
import { normalizeSocialUrl } from "@/lib/urlUtils";

interface OrganizationSchema {
  "@type": "Organization";
  name: string;
  description: string;
  url: string;
  logo: string;
  sameAs: string[];
}

export function getOrganizationSchema(): OrganizationSchema {
  return {
    "@type": "Organization",
    name: "Agaseke",
    description:
      "The premier platform for African creators to monetize their content and grow their community through support from fans.",
    url: baseUrl,
    logo: `${baseUrl}/agaseke.png`,
    sameAs: [
      "https://x.com/Agaseke_support",
      "https://www.instagram.com/agaseke_support",
      "https://www.facebook.com/agaseke",
    ],
  };
}

export function getWebsiteSchema() {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Agaseke",
    url: baseUrl,
    description: "Support African creators through donations and subscriptions.",
    publisher: getOrganizationSchema(),
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${baseUrl}/explore?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
  };
}

export function getOrganizationSchemaJsonLd() {
  const org = getOrganizationSchema();
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: org.name,
    description: org.description,
    url: org.url,
    logo: org.logo,
    sameAs: org.sameAs,
    contactPoint: {
      "@type": "ContactPoint",
      contactType: "customer support",
      availableLanguage: ["English", "Kinyarwanda"],
    },
  };
}

export function getBreadcrumbSchema(
  items: Array<{ name: string; url: string }>,
) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: item.url.startsWith("http") ? item.url : `${baseUrl}${item.url}`,
    })),
  };
}

export function getCreatorProfileSchema(
  handle: string,
  name: string,
  bio: string | null,
  image: string | null,
  _verified: boolean,
  socials: {
    twitter?: string | null;
    instagram?: string | null;
    linkedin?: string | null;
    youtube?: string | null;
    tiktok?: string | null;
    web?: string | null;
  },
  views?: number,
) {
  const sameAs = [
    normalizeSocialUrl(socials.twitter, "twitter"),
    normalizeSocialUrl(socials.instagram, "instagram"),
    normalizeSocialUrl(socials.linkedin, "linkedin"),
    normalizeSocialUrl(socials.youtube, "youtube"),
    normalizeSocialUrl(socials.tiktok, "tiktok"),
    normalizeSocialUrl(socials.web, "web"),
  ].filter((value): value is string => Boolean(value));

  return {
    "@context": "https://schema.org",
    "@type": "Person",
    name,
    alternateName: handle,
    identifier: handle,
    jobTitle: "Creator",
    description: bio || `Content creator on Agaseke`,
    image: image || `${baseUrl}/agaseke.png`,
    url: `${baseUrl}/${handle}`,
    ...(sameAs.length > 0 && { sameAs }),
    ...(typeof views === "number" && views > 0 && {
      interactionStatistic: {
        "@type": "InteractionCounter",
        interactionType: "https://schema.org/WatchAction",
        userInteractionCount: views,
      },
    }),
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": `${baseUrl}/${handle}`,
    },
  };
}

export function getProductSchema(
  name: string,
  description: string,
  price: number,
  currency: string,
  image: string,
  creatorName: string,
  url: string,
  inStock = true,
) {
  const fullUrl = url.startsWith("http") ? url : `${baseUrl}${url}`;
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name,
    description,
    ...(image ? { image } : {}),
    offers: {
      "@type": "Offer",
      price,
      priceCurrency: currency,
      availability: inStock
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
      url: fullUrl,
      seller: {
        "@type": "Person",
        name: creatorName,
      },
    },
    url: fullUrl,
  };
}

export function getGiveawaySchema(
  title: string,
  description: string,
  organizerName: string,
  organizerUrl: string,
  startDate?: Date,
  endDate?: Date,
  prizeValue?: number,
  currency = "RWF",
  image?: string,
  url?: string,
) {
  const fullOrganizerUrl = organizerUrl.startsWith("http")
    ? organizerUrl
    : `${baseUrl}${organizerUrl}`;
  const fullUrl = url
    ? url.startsWith("http")
      ? url
      : `${baseUrl}${url}`
    : undefined;

  return {
    "@context": "https://schema.org",
    "@type": "Event",
    name: title,
    description,
    ...(image ? { image } : {}),
    ...(fullUrl ? { url: fullUrl } : {}),
    eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
    eventStatus: "https://schema.org/EventScheduled",
    organizer: {
      "@type": "Person",
      name: organizerName,
      url: fullOrganizerUrl,
    },
    ...(startDate && !Number.isNaN(startDate.getTime())
      ? { startDate: startDate.toISOString() }
      : {}),
    ...(endDate && !Number.isNaN(endDate.getTime())
      ? { endDate: endDate.toISOString() }
      : {}),
    offers: {
      "@type": "Offer",
      price: 0,
      priceCurrency: currency,
      availability: "https://schema.org/InStock",
      ...(fullUrl ? { url: fullUrl } : {}),
      ...(typeof prizeValue === "number" && prizeValue > 0
        ? { description: `Prize value: ${prizeValue} ${currency}` }
        : {}),
    },
  };
}

export function getFAQSchema(
  questions: Array<{ question: string; answer: string }>,
) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: questions.map((q) => ({
      "@type": "Question",
      name: q.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: q.answer,
      },
    })),
  };
}

export function getArticleSchema({
  headline,
  description,
  image,
  url,
  authorName,
  authorUrl,
  publishedTime,
  modifiedTime,
}: {
  headline: string;
  description: string;
  image: string;
  url: string;
  authorName: string;
  authorUrl?: string;
  publishedTime?: string;
  modifiedTime?: string;
}) {
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline,
    description,
    image: image || undefined,
    url,
    author: {
      "@type": "Person",
      name: authorName,
      ...(authorUrl && { url: authorUrl }),
    },
    publisher: getOrganizationSchema(),
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": url,
    },
    ...(publishedTime && { datePublished: publishedTime }),
    ...(modifiedTime && { dateModified: modifiedTime }),
    ...((publishedTime || modifiedTime) && {
      dateCreated: publishedTime || modifiedTime,
    }),
  };
}

export function getEventSchema({
  name,
  description,
  image,
  url,
  organizerName,
  organizerUrl,
  startDate,
  endDate,
  location,
}: {
  name: string;
  description: string;
  image: string;
  url: string;
  organizerName: string;
  organizerUrl?: string;
  startDate?: string;
  endDate?: string;
  location?: string;
}) {
  return {
    "@context": "https://schema.org",
    "@type": "Event",
    name,
    description,
    image: image || undefined,
    url,
    organizer: {
      "@type": "Person",
      name: organizerName,
      ...(organizerUrl && { url: organizerUrl }),
    },
    ...(startDate && { startDate }),
    ...(endDate && { endDate }),
    ...(location && {
      location: {
        "@type": "Place",
        name: location,
      },
    }),
  };
}

export function getPostSchema({
  headline,
  description,
  image,
  url,
  authorName,
  authorUrl,
  publishedTime,
  modifiedTime,
  views,
  commentCount,
}: {
  headline: string;
  description: string;
  image?: string;
  url: string;
  authorName: string;
  authorUrl?: string;
  publishedTime?: string;
  modifiedTime?: string;
  views?: number;
  commentCount?: number;
}) {
  const fullUrl = url.startsWith("http") ? url : `${baseUrl}${url}`;
  const fullAuthorUrl = authorUrl
    ? authorUrl.startsWith("http")
      ? authorUrl
      : `${baseUrl}${authorUrl}`
    : undefined;

  return {
    "@context": "https://schema.org",
    "@type": "SocialMediaPosting",
    headline,
    articleBody: description,
    description,
    ...(image ? { image } : {}),
    url: fullUrl,
    author: {
      "@type": "Person",
      name: authorName,
      ...(fullAuthorUrl ? { url: fullAuthorUrl } : {}),
    },
    publisher: getOrganizationSchema(),
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": fullUrl,
    },
    ...(publishedTime ? { datePublished: publishedTime } : {}),
    ...(modifiedTime ? { dateModified: modifiedTime } : {}),
    ...(typeof views === "number" || typeof commentCount === "number"
      ? {
          interactionStatistic: [
            ...(typeof views === "number"
              ? [
                  {
                    "@type": "InteractionCounter",
                    interactionType: "https://schema.org/WatchAction",
                    userInteractionCount: views,
                  },
                ]
              : []),
            ...(typeof commentCount === "number"
              ? [
                  {
                    "@type": "InteractionCounter",
                    interactionType: "https://schema.org/CommentAction",
                    userInteractionCount: commentCount,
                  },
                ]
              : []),
          ],
        }
      : {}),
  };
}
