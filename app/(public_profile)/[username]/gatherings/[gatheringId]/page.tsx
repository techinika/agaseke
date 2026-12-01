export const revalidate = 300;

/* eslint-disable @typescript-eslint/no-explicit-any */
import { cache } from "react";
import { notFound } from "next/navigation";
import { adminDb } from "@/db/firebaseAdmin";
import { Metadata } from "next";
import { baseUrl } from "@/lib/baseUrl";
import GatheringDetailPage from "@/components/pages/public/GatheringDetailPage";
import EventSchema from "@/components/seo/EventSchema";
import {
  clampDescription,
  creatorOwnsDocument,
  parseEventDateIso,
} from "@/lib/seo";

const getCreatorData = cache(async (username: string) => {
  try {
    const snap = await adminDb.collection("creators").doc(username).get();
    return snap.exists ? snap.data() : null;
  } catch {
    return null;
  }
});

const getGathering = cache(async (gatheringId: string) => {
  try {
    const snap = await adminDb.collection("creatorGatherings").doc(gatheringId).get();
    return snap.exists ? ({ id: snap.id, ...snap.data() } as Record<string, any>) : null;
  } catch {
    return null;
  }
});

function serialize<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ username: string; gatheringId: string }>;
}): Promise<Metadata> {
  const { username, gatheringId } = await params;
  const [creator, gathering] = await Promise.all([
    getCreatorData(username),
    getGathering(gatheringId),
  ]);

  if (
    !creator ||
    !gathering ||
    !creatorOwnsDocument(gathering, creator as Record<string, unknown>, username)
  ) {
    return { title: "Event Not Found", robots: { index: false, follow: false } };
  }

  const displayName = creator.name || username;
  const title = gathering.title || "Event";
  const image = gathering.coverUrl || creator.profilePicture || `${baseUrl}/agaseke.png`;
  const description = clampDescription(
    gathering.description,
    `RSVP to ${title} by ${displayName} on Agaseke.`,
  );

  return {
    title: `${title} — ${displayName} Events`,
    description,
    alternates: { canonical: `/${username}/gatherings/${gatheringId}` },
    keywords: [displayName, username, title, "event", "gathering", "meetup", "Agaseke"],
    openGraph: {
      title: `${title} | ${displayName} | Agaseke`,
      description,
      url: `${baseUrl}/${username}/gatherings/${gatheringId}`,
      siteName: "Agaseke",
      images: [{ url: image, width: 1200, height: 630, alt: title }],
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title: `${title} | ${displayName} | Agaseke`,
      description,
      images: [image],
    },
    robots: { index: true, follow: true },
  };
}

async function page({
  params,
}: {
  params: Promise<{ username: string; gatheringId: string }>;
}) {
  const { username, gatheringId } = await params;
  const [creator, gathering] = await Promise.all([
    getCreatorData(username),
    getGathering(gatheringId),
  ]);

  if (
    !creator ||
    !gathering ||
    !creatorOwnsDocument(gathering, creator as Record<string, unknown>, username)
  ) {
    notFound();
  }

  const displayName = creator.name || username;
  const title = gathering.title || "Event";
  const image = gathering.coverUrl || creator.profilePicture || `${baseUrl}/agaseke.png`;
  const startDate = parseEventDateIso(gathering.date, gathering.time);
  const serializedCreator = serialize(creator);
  const serializedGathering = serialize(gathering);

  return (
    <>
      <EventSchema
        name={title}
        description={clampDescription(
          gathering.description,
          `RSVP to ${title} by ${displayName} on Agaseke.`,
        )}
        image={image}
        url={`/${username}/gatherings/${gatheringId}`}
        organizerName={displayName}
        organizerHandle={username}
        organizerUrl={`/${username}`}
        startDate={startDate}
        location={gathering.location || undefined}
      />
      <GatheringDetailPage
        username={username}
        gatheringId={gatheringId}
        initialGathering={serializedGathering as any}
        initialCreator={serializedCreator}
      />
    </>
  );
}

export default page;
