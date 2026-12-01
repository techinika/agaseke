import JsonLd from "@/components/seo/JsonLd";
import { getEventSchema, getBreadcrumbSchema } from "@/lib/schemas";
import { baseUrl } from "@/lib/baseUrl";

interface EventSchemaProps {
  name: string;
  description: string;
  image: string;
  url: string;
  organizerName: string;
  organizerHandle?: string;
  organizerUrl?: string;
  startDate?: string;
  endDate?: string;
  location?: string;
}

export default function EventSchema({
  name,
  description,
  image,
  url,
  organizerName,
  organizerHandle,
  organizerUrl,
  startDate,
  endDate,
  location,
}: EventSchemaProps) {
  const resolvedHandle =
    organizerHandle ||
    organizerUrl?.replace(/^https?:\/\/[^/]+/, "").replace(/^\//, "") ||
    "";
  const resolvedOrganizerPath = organizerUrl || (resolvedHandle ? `/${resolvedHandle}` : "/explore");

  const event = getEventSchema({
    name,
    description,
    image,
    url: `${baseUrl}${url}`,
    organizerName,
    organizerUrl: `${baseUrl}${resolvedOrganizerPath}`,
    startDate,
    endDate,
    location,
  });

  const breadcrumbs = getBreadcrumbSchema([
    { name: "Home", url: "/" },
    { name: organizerName, url: resolvedOrganizerPath },
    {
      name: "Events",
      url: resolvedHandle ? `/${resolvedHandle}?tab=gatherings` : resolvedOrganizerPath,
    },
    { name, url },
  ]);

  return (
    <>
      <JsonLd data={event} />
      <JsonLd data={breadcrumbs} />
    </>
  );
}