export const revalidate = 300;

import { cache } from "react";
import { notFound } from "next/navigation";
import { adminDb } from "@/db/firebaseAdmin";
import { Metadata } from "next";
import { baseUrl } from "@/lib/baseUrl";
import BookingPage from "@/components/pages/public/BookingPage";

const getCreatorData = cache(async (username: string) => {
  try {
    // 1. Try direct lookup by document ID (handle)
    const snap = await adminDb.collection("creators").doc(username).get();
    if (snap.exists) return snap.data();

    // 2. Look up profiles by username to find the uid, then find the creator
    const profileQuery = await adminDb
      .collection("profiles")
      .where("username", "==", username)
      .limit(1)
      .get();
    if (!profileQuery.empty) {
      const profile = profileQuery.docs[0].data();
      if (profile?.uid) {
        const byUid = await adminDb
          .collection("creators")
          .where("uid", "==", profile.uid)
          .limit(1)
          .get();
        if (!byUid.empty) return byUid.docs[0].data();
      }
    }

    // 3. Fallback: try treating the param as a raw uid
    const raw = await adminDb
      .collection("creators")
      .where("uid", "==", username)
      .limit(1)
      .get();
    if (!raw.empty) return raw.docs[0].data();

    return null;
  } catch (error) {
    console.error("Error fetching creator data:", error);
    return null;
  }
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ username: string }>;
}): Promise<Metadata> {
  const { username } = await params;
  const creator = await getCreatorData(username);

  if (!creator) {
    return { title: "Booking Not Found", robots: { index: false, follow: false } };
  }

  const displayName = creator.name || username;
  const bookingEnabled = creator.bookingEnabled !== false;
  const image = creator.profilePicture || `${baseUrl}/agaseke.png`;

  return {
    title: `Book a Meeting with ${displayName}`,
    description: `Schedule a 1-on-1 meeting or session with ${displayName} on Agaseke.`,
    alternates: { canonical: `/${username}/booking` },
    openGraph: {
      title: `Book a Meeting | ${displayName} | Agaseke`,
      description: `Schedule a 1-on-1 meeting or session with ${displayName}.`,
      url: `${baseUrl}/${username}/booking`,
      siteName: "Agaseke",
      images: [
        {
          url: image,
          width: 1200,
          height: 630,
          alt: displayName,
        },
      ],
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title: `Book a Meeting | ${displayName} | Agaseke`,
      description: `Schedule a 1-on-1 meeting or session with ${displayName}.`,
      images: [image],
    },
    robots: bookingEnabled
      ? { index: true, follow: true }
      : { index: false, follow: true },
  };
}

async function page({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  const rawCreator = await getCreatorData(username);
  if (!rawCreator) {
    notFound();
  }
  const creator = JSON.parse(JSON.stringify(rawCreator));
  return <BookingPage username={username} creator={creator} />;
}

export default page;
