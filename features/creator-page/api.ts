import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  where,
} from "firebase/firestore";
import { db } from "@/db/firebase";
import type {
  CreatorPageCreator,
  CreatorPagePartner,
  CreatorPagePost,
  CreatorPageProfile,
} from "./types";
import { countUniqueSupporters } from "./supporterCount";

function requireDb() {
  if (!db) throw new Error("Firebase is not configured");
  return db;
}

export async function fetchCreatorRecord(username: string): Promise<{
  creator: CreatorPageCreator;
  profile: CreatorPageProfile | null;
  referralId: string | null;
} | null> {
  const database = requireDb();
  const creatorSnap = await getDoc(doc(database, "creators", username));
  if (!creatorSnap.exists()) return null;

  const creator = creatorSnap.data() as CreatorPageCreator;
  let profile: CreatorPageProfile | null = null;
  let referralId: string | null = null;

  if (creator.uid) {
    const profileSnap = await getDoc(doc(database, "profiles", creator.uid));
    if (profileSnap.exists()) {
      profile = profileSnap.data() as CreatorPageProfile;
      if (profile.referralCreator) {
        const referralSnap = await getDoc(
          doc(database, "creators", String(profile.referralCreator)),
        );
        if (referralSnap.exists()) {
          referralId = (referralSnap.data().uid as string) || null;
        }
      }
    }
  }

  return { creator, profile, referralId };
}

async function fetchPosts(
  creatorHandle: string,
  creatorUid: string,
  isPrivate: boolean,
): Promise<CreatorPagePost[]> {
  const database = requireDb();
  const snapshot = await getDocs(
    query(
      collection(database, "creatorContent"),
      where("creatorId", "in", [creatorHandle, creatorUid]),
      where("isPrivate", "==", isPrivate),
      limit(10),
    ),
  );

  return snapshot.docs.map(
    (item) => ({ id: item.id, ...item.data() }) as CreatorPagePost,
  );
}

export async function fetchPublicPosts(
  creatorHandle: string,
  creatorUid: string,
): Promise<CreatorPagePost[]> {
  const posts = await fetchPosts(creatorHandle, creatorUid, false);
  return posts.filter((post) => post.status !== "draft");
}

export async function fetchPrivatePosts(
  creatorHandle: string,
  creatorUid: string,
): Promise<CreatorPagePost[]> {
  return fetchPosts(creatorHandle, creatorUid, true);
}

export async function isSupportingCreator(
  supporterId: string,
  creatorId: string,
): Promise<boolean> {
  const database = requireDb();
  const snapshot = await getDocs(
    query(
      collection(database, "supportedCreators"),
      where("supporterId", "==", supporterId),
      where("creatorId", "==", creatorId),
    ),
  );
  return !snapshot.empty;
}

export async function fetchFeaturedPartners(
  creatorUid: string,
): Promise<CreatorPagePartner[]> {
  const database = requireDb();
  const snapshot = await getDocs(
    query(
      collection(database, "creatorPartners"),
      where("creatorId", "==", creatorUid),
      where("featured", "==", true),
    ),
  );
  return snapshot.docs.map(
    (item) => ({ id: item.id, ...item.data() }) as CreatorPagePartner,
  );
}

import { isSubscriptionActive } from "@/lib/contentAccess";

export async function fetchActiveCommunityTierIds(
  userId: string,
  creatorHandle: string,
): Promise<string[]> {
  if (!userId || !creatorHandle) return [];
  const database = requireDb();
  const snapshot = await getDocs(
    query(
      collection(database, "communitySubscriptions"),
      where("userId", "==", userId),
    ),
  );
  const tierIds = new Set<string>();
  for (const docSnap of snapshot.docs) {
    const d = docSnap.data() as Record<string, unknown>;
    if (d.creatorHandle !== creatorHandle) continue;
    if (!isSubscriptionActive(d)) continue;
    const tierId = typeof d.tierId === "string" ? d.tierId.trim() : "";
    if (tierId) tierIds.add(tierId);
  }
  return Array.from(tierIds);
}

export async function fetchUniqueSupporterCount(
  creatorHandle: string,
  supporterUids?: Record<string, unknown> | null,
): Promise<number> {
  if (!creatorHandle) {
    return countUniqueSupporters({ supporterUids });
  }
  try {
    const database = requireDb();
    const [supportsResult, subsResult] = await Promise.allSettled([
      getDocs(
        query(
          collection(database, "supportedCreators"),
          where("creatorId", "==", creatorHandle),
        ),
      ),
      getDocs(
        query(
          collection(database, "communitySubscriptions"),
          where("creatorHandle", "==", creatorHandle),
        ),
      ),
    ]);
    const supportedRows =
      supportsResult.status === "fulfilled"
        ? supportsResult.value.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Record<string, unknown>),
          }))
        : [];
    const communitySubscriptions =
      subsResult.status === "fulfilled"
        ? subsResult.value.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Record<string, unknown>),
          }))
        : [];
    return countUniqueSupporters({
      supporterUids,
      supportedRows,
      communitySubscriptions,
    });
  } catch {
    return countUniqueSupporters({ supporterUids });
  }
}

export async function countCreatorView(username: string): Promise<void> {
  const { trackView } = await import("@/lib/viewTracker");
  trackView("creator", username);
}
