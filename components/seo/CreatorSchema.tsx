import { getCreatorProfileSchema, getBreadcrumbSchema } from "@/lib/schemas";
import { safeJsonLd } from "@/lib/safeJsonLd";
import type { CreatorPageCreator } from "@/features/creator-page/types";

interface CreatorSchemaProps {
  creator: Partial<CreatorPageCreator> & {
    name?: string;
    views?: number;
  };
  handle: string;
}

export default function CreatorSchema({ creator, handle }: CreatorSchemaProps) {
  const displayName = creator.name || handle;
  const profile = getCreatorProfileSchema(
    handle,
    displayName,
    creator.bio || null,
    creator.profilePicture || null,
    Boolean(creator.verified),
    {
      twitter: creator.socials?.twitter || null,
      instagram: creator.socials?.instagram || null,
      linkedin: creator.socials?.linkedin || null,
      youtube: creator.socials?.youtube || null,
      tiktok: creator.socials?.tiktok || null,
      web: creator.socials?.web || null,
    },
    typeof creator.views === "number" ? creator.views : undefined,
  );

  const breadcrumbs = getBreadcrumbSchema([
    { name: "Home", url: "/" },
    { name: "Explore", url: "/explore" },
    { name: displayName, url: `/${handle}` },
  ]);

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(profile) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbs) }}
      />
    </>
  );
}
