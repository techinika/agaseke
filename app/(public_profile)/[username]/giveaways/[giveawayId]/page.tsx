export const revalidate = 300;

/* eslint-disable @typescript-eslint/no-explicit-any */
import { cache } from "react";
import { notFound } from "next/navigation";
import { adminDb } from "@/db/firebaseAdmin";
import { Metadata } from "next";
import { baseUrl } from "@/lib/baseUrl";
import GiveawayDetailPage from "@/components/pages/public/GiveawayDetailPage";
import GiveawaySchema from "@/components/seo/GiveawaySchema";
import {
  clampDescription,
  creatorOwnsDocument,
  toValidDate,
} from "@/lib/seo";

const getCreatorData = cache(async (username: string) => {
  try {
    const snap = await adminDb.collection("creators").doc(username).get();
    return snap.exists ? snap.data() : null;
  } catch {
    return null;
  }
});

const getGiveaway = cache(async (giveawayId: string) => {
  try {
    const snap = await adminDb.collection("giveaways").doc(giveawayId).get();
    return snap.exists ? ({ id: snap.id, ...snap.data() } as Record<string, any>) : null;
  } catch {
    return null;
  }
});

function serializeGiveaway(giveaway: Record<string, any>) {
  const serialized = JSON.parse(JSON.stringify(giveaway));
  const endDate = toValidDate(giveaway.endDate);
  const startDate = toValidDate(giveaway.startDate);
  const createdAt = toValidDate(giveaway.createdAt);
  if (endDate) serialized.endDate = endDate.toISOString();
  if (startDate) serialized.startDate = startDate.toISOString();
  if (createdAt) serialized.createdAt = createdAt.toISOString();
  return serialized;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ username: string; giveawayId: string }>;
}): Promise<Metadata> {
  const { username, giveawayId } = await params;
  const [creator, giveaway] = await Promise.all([
    getCreatorData(username),
    getGiveaway(giveawayId),
  ]);

  if (
    !creator ||
    !giveaway ||
    !creatorOwnsDocument(giveaway, creator as Record<string, unknown>, username)
  ) {
    return { title: "Giveaway Not Found", robots: { index: false, follow: false } };
  }

  const displayName = creator.name || username;
  const title = giveaway.title || "Giveaway";
  const image =
    giveaway.coverUrl || giveaway.imageUrl || creator.profilePicture || `${baseUrl}/agaseke.png`;
  const description = clampDescription(
    giveaway.description,
    `Enter to win ${title} by ${displayName} on Agaseke.`,
  );

  return {
    title: `${title} — ${displayName} Giveaway`,
    description,
    alternates: { canonical: `/${username}/giveaways/${giveawayId}` },
    keywords: [displayName, username, title, "giveaway", "contest", "win", "Agaseke"],
    openGraph: {
      title: `${title} | ${displayName} | Agaseke`,
      description,
      url: `${baseUrl}/${username}/giveaways/${giveawayId}`,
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
  params: Promise<{ username: string; giveawayId: string }>;
}) {
  const { username, giveawayId } = await params;
  const [creator, giveaway] = await Promise.all([
    getCreatorData(username),
    getGiveaway(giveawayId),
  ]);

  if (
    !creator ||
    !giveaway ||
    !creatorOwnsDocument(giveaway, creator as Record<string, unknown>, username)
  ) {
    notFound();
  }

  const displayName = creator.name || username;
  const title = giveaway.title || "Giveaway";
  const image =
    giveaway.coverUrl || giveaway.imageUrl || creator.profilePicture || `${baseUrl}/agaseke.png`;
  const startDate = toValidDate(giveaway.startDate || giveaway.createdAt);
  const endDate = toValidDate(giveaway.endDate);
  const serializedCreator = JSON.parse(JSON.stringify(creator));
  const serializedGiveaway = serializeGiveaway(giveaway);

  return (
    <>
      <GiveawaySchema
        title={title}
        description={clampDescription(
          giveaway.description,
          `Enter to win ${title} by ${displayName} on Agaseke.`,
        )}
        url={`/${username}/giveaways/${giveawayId}`}
        organizerName={displayName}
        organizerHandle={username}
        organizerUrl={`/${username}`}
        startDate={startDate}
        endDate={endDate}
        prizeValue={giveaway.prizeValue as number | undefined}
        currency={String(giveaway.currency || creator.currency || "RWF")}
        image={image}
      />
      <GiveawayDetailPage
        username={username}
        giveawayId={giveawayId}
        initialGiveaway={serializedGiveaway as any}
        initialCreator={serializedCreator}
      />
    </>
  );
}

export default page;
