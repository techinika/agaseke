import JsonLd from "@/components/seo/JsonLd";
import { getGiveawaySchema, getBreadcrumbSchema } from "@/lib/schemas";

interface GiveawaySchemaProps {
  title: string;
  description: string;
  url: string;
  organizerName: string;
  organizerHandle?: string;
  organizerUrl?: string;
  startDate?: Date;
  endDate?: Date;
  prizeValue?: number;
  currency?: string;
  image?: string;
}

export default function GiveawaySchema({
  title,
  description,
  url,
  organizerName,
  organizerHandle,
  organizerUrl,
  startDate,
  endDate,
  prizeValue,
  currency = "RWF",
  image,
}: GiveawaySchemaProps) {
  const resolvedHandle =
    organizerHandle ||
    organizerUrl?.replace(/^https?:\/\/[^/]+/, "").replace(/^\//, "") ||
    "";
  const resolvedOrganizerPath =
    organizerUrl || (resolvedHandle ? `/${resolvedHandle}` : "/explore");

  const giveawayEvent = getGiveawaySchema(
    title,
    description,
    organizerName,
    resolvedOrganizerPath,
    startDate,
    endDate,
    prizeValue,
    currency,
    image,
    url,
  );

  const breadcrumbs = getBreadcrumbSchema([
    { name: "Home", url: "/" },
    { name: organizerName, url: resolvedOrganizerPath },
    {
      name: "Giveaways",
      url: resolvedHandle ? `/${resolvedHandle}?tab=giveaways` : resolvedOrganizerPath,
    },
    { name: title, url },
  ]);

  return (
    <>
      <JsonLd data={giveawayEvent} />
      <JsonLd data={breadcrumbs} />
    </>
  );
}