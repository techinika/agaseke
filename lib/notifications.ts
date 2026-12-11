export type NotificationType =
  | "support_received"
  | "new_sale"
  | "new_order"
  | "verification_approved"
  | "verification_rejected"
  | "new_message"
  | "new_content"
  | "new_product"
  | "new_gathering"
  | "new_giveaway"
  | "booking_request"
  | "booking_accepted"
  | "booking_declined"
  | "booking_paid"
  | "payout_processed"
  | "broadcast_received"
  | "new_user"
  | "new_creator"
  | "new_transaction"
  | "withdrawal"
  | "new_like"
  | "likes_milestone"
  | "new_comment"
  | "booking_reminder";

export interface Notification {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  createdAt: unknown;
  metadata?: Record<string, unknown>;
  link?: string;
  imageUrl?: string;
  actorName?: string;
  actorId?: string;
}

export interface CreateNotificationParams {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  metadata?: Record<string, unknown>;
  link?: string;
  imageUrl?: string;
  actorName?: string;
  actorId?: string;
}

export function getNotificationIconKey(type: NotificationType): string {
  const iconMap: Record<NotificationType, string> = {
    support_received: "heart",
    new_sale: "shoppingBag",
    new_order: "package",
    verification_approved: "checkCircle",
    verification_rejected: "xCircle",
    new_message: "messageSquare",
    new_content: "fileText",
    new_product: "store",
    new_gathering: "calendar",
    new_giveaway: "gift",
    booking_request: "calendarClock",
    booking_accepted: "checkCircle",
    booking_declined: "xCircle",
    booking_paid: "creditCard",
    payout_processed: "wallet",
    broadcast_received: "megaphone",
    new_user: "userPlus",
    new_creator: "userCheck",
    new_transaction: "creditCard",
    withdrawal: "wallet",
    new_like: "heart",
    likes_milestone: "sparkles",
    new_comment: "messageSquare",
    booking_reminder: "calendarClock",
  };
  return iconMap[type] || "bell";
}

import {
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  doc,
  updateDoc,
  getDocs,
  writeBatch,
  type Query,
  type QuerySnapshot,
  type DocumentData,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "@/db/firebase";

const NOTIFICATIONS_LIST_LIMIT = 100;

function isMissingIndexError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String((error as { code?: unknown }).code) : "";
  const message =
    "message" in error ? String((error as { message?: unknown }).message) : "";
  return (
    code === "failed-precondition" ||
    message.toLowerCase().includes("requires an index")
  );
}

function subscribeWithIndexFallback(
  primaryQuery: Query<DocumentData>,
  fallbackQuery: Query<DocumentData>,
  onSnapshotData: (snapshot: QuerySnapshot<DocumentData>) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  let activeUnsub: Unsubscribe | null = null;
  let cancelled = false;

  activeUnsub = onSnapshot(
    primaryQuery,
    onSnapshotData,
    (error: Error) => {
      if (cancelled) return;
      if (isMissingIndexError(error)) {
        activeUnsub = onSnapshot(fallbackQuery, onSnapshotData, (fallbackErr: Error) => {
          if (!cancelled) onError?.(fallbackErr);
        });
        return;
      }
      onError?.(error);
    },
  );

  return () => {
    cancelled = true;
    activeUnsub?.();
  };
}

export function subscribeToNotifications(
  userId: string,
  onData: (notifications: Notification[]) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  if (!db) return () => {};
  const primaryQuery = query(
    collection(db, "notifications"),
    where("userId", "==", userId),
    orderBy("createdAt", "desc"),
    limit(NOTIFICATIONS_LIST_LIMIT),
  );
  const fallbackQuery = query(
    collection(db, "notifications"),
    where("userId", "==", userId),
  );

  return subscribeWithIndexFallback(
    primaryQuery,
    fallbackQuery,
    (snapshot) => {
      const notifs = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Record<string, unknown>),
      })) as Notification[];
      onData(notifs);
    },
    onError,
  );
}

export async function markNotificationAsRead(notificationId: string): Promise<void> {
  if (!db) return;
  await updateDoc(doc(db, "notifications", notificationId), { read: true });
}

export async function markAllNotificationsAsRead(userId: string): Promise<void> {
  if (!db) return;
  let unreadDocs;
  try {
    const unreadQuery = query(
      collection(db, "notifications"),
      where("userId", "==", userId),
      where("read", "==", false),
    );
    const snapshot = await getDocs(unreadQuery);
    unreadDocs = snapshot.docs;
  } catch (err) {
    if (!isMissingIndexError(err)) throw err;
    const fallbackSnap = await getDocs(
      query(collection(db, "notifications"), where("userId", "==", userId)),
    );
    unreadDocs = fallbackSnap.docs.filter((d) => !d.data().read);
  }
  if (unreadDocs.length === 0) return;

  for (let i = 0; i < unreadDocs.length; i += 450) {
    const batch = writeBatch(db);
    unreadDocs.slice(i, i + 450).forEach((d) => {
      batch.update(d.ref, { read: true });
    });
    await batch.commit();
  }
}

interface UnreadHubEntry {
  latestCount: number | null;
  subscribers: Set<(count: number) => void>;
  errorSubscribers: Set<(error: Error) => void>;
  unsub: Unsubscribe;
}

const unreadCountHub = new Map<string, UnreadHubEntry>();

export function subscribeToUnreadNotificationCount(
  userId: string,
  onCount: (count: number) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  if (!db) return () => {};

  const existing = unreadCountHub.get(userId);
  if (existing) {
    existing.subscribers.add(onCount);
    if (onError) existing.errorSubscribers.add(onError);
    if (existing.latestCount !== null) {
      onCount(existing.latestCount);
    }
    return () => {
      existing.subscribers.delete(onCount);
      if (onError) existing.errorSubscribers.delete(onError);
      if (existing.subscribers.size === 0) {
        existing.unsub();
        unreadCountHub.delete(userId);
      }
    };
  }

  const entry: UnreadHubEntry = {
    latestCount: null,
    subscribers: new Set([onCount]),
    errorSubscribers: new Set(onError ? [onError] : []),
    unsub: () => {},
  };

  const unreadOnlyQuery = query(
    collection(db, "notifications"),
    where("userId", "==", userId),
    where("read", "==", false),
  );
  const fallbackQuery = query(
    collection(db, "notifications"),
    where("userId", "==", userId),
  );

  unreadCountHub.set(userId, entry);

  let usedFallback = false;
  let activeUnsub: Unsubscribe | null = null;
  let cancelled = false;

  const handleSnapshot = (snapshot: QuerySnapshot<DocumentData>) => {
    const count = usedFallback
      ? snapshot.docs.filter((d) => !d.data().read).length
      : snapshot.size;
    entry.latestCount = count;
    entry.subscribers.forEach((cb) => cb(count));
  };

  activeUnsub = onSnapshot(
    unreadOnlyQuery,
    handleSnapshot,
    (error: Error) => {
      if (cancelled) return;
      if (!usedFallback && isMissingIndexError(error)) {
        usedFallback = true;
        activeUnsub = onSnapshot(fallbackQuery, handleSnapshot, (fallbackErr: Error) => {
          if (!cancelled) entry.errorSubscribers.forEach((cb) => cb(fallbackErr));
        });
        return;
      }
      entry.errorSubscribers.forEach((cb) => cb(error));
    },
  );

  entry.unsub = () => {
    cancelled = true;
    activeUnsub?.();
  };

  return () => {
    entry.subscribers.delete(onCount);
    if (onError) entry.errorSubscribers.delete(onError);
    if (entry.subscribers.size === 0) {
      entry.unsub();
      unreadCountHub.delete(userId);
    }
  };
}

function createdAtMillis(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "object" && "toMillis" in value && typeof (value as { toMillis: () => number }).toMillis === "function") {
    return (value as { toMillis: () => number }).toMillis();
  }
  if (typeof value === "string" || typeof value === "number") {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

export function subscribeToBroadcastNotices(
  userId: string,
  onData: (notices: Array<Record<string, unknown>>) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  if (!db) return () => {};
  const primaryQuery = query(
    collection(db, "notifications"),
    where("userId", "==", userId),
    where("type", "==", "broadcast_received"),
    orderBy("createdAt", "desc"),
    limit(NOTIFICATIONS_LIST_LIMIT),
  );
  const fallbackQuery = query(
    collection(db, "notifications"),
    where("userId", "==", userId),
  );

  return subscribeWithIndexFallback(
    primaryQuery,
    fallbackQuery,
    (snap) => {
      const items = snap.docs
        .map(
          (d): Record<string, unknown> => ({
            id: d.id,
            ...(d.data() as Record<string, unknown>),
          }),
        )
        .filter((item) => item.type === "broadcast_received")
        .sort((a, b) => createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt))
        .slice(0, NOTIFICATIONS_LIST_LIMIT);
      onData(items);
    },
    onError,
  );
}
