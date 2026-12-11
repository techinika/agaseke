import {
  collection,
  getDocs,
  orderBy,
  query,
  type QueryConstraint,
} from "firebase/firestore";
import { db } from "@/db/firebase";

export type CachedReferenceRecord = Record<string, unknown> & { id: string };

const CACHE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry<T> {
  expiresAt: number;
  data: T;
}

const memoryCache = new Map<string, CacheEntry<CachedReferenceRecord[]>>();
const inFlightRequests = new Map<string, Promise<CachedReferenceRecord[]>>();

let allowCacheInTests = false;

export function setReferenceCacheTestMode(enabled: boolean): void {
  allowCacheInTests = enabled;
}

export function clearReferenceCache(): void {
  memoryCache.clear();
  inFlightRequests.clear();
}

function shouldUseCache(): boolean {
  if (allowCacheInTests) return true;
  if (typeof process !== "undefined" && Boolean(process.env.VITEST)) {
    return false;
  }
  return true;
}

async function fetchCachedCollection(
  key: string,
  collectionName: string,
  constraints: QueryConstraint[] = [],
): Promise<CachedReferenceRecord[]> {
  if (!db) return [];

  const cachingEnabled = shouldUseCache();
  const now = Date.now();

  if (cachingEnabled) {
    const cached = memoryCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }
    const pending = inFlightRequests.get(key);
    if (pending) {
      return pending;
    }
  }

  const request = (async () => {
    const ref = collection(db, collectionName);
    const snap =
      constraints.length > 0
        ? await getDocs(query(ref, ...constraints))
        : await getDocs(ref);
    const rows = snap.docs.map((docSnap) => ({
      id: docSnap.id,
      ...(docSnap.data() as Record<string, unknown>),
    }));
    if (cachingEnabled) {
      memoryCache.set(key, {
        expiresAt: Date.now() + CACHE_TTL_MS,
        data: rows,
      });
    }
    return rows;
  })();

  if (cachingEnabled) {
    inFlightRequests.set(key, request);
  }

  try {
    return await request;
  } finally {
    inFlightRequests.delete(key);
  }
}

export async function fetchCachedCountries(): Promise<CachedReferenceRecord[]> {
  return fetchCachedCollection("countries:name_asc", "countries", [
    orderBy("name", "asc"),
  ]);
}

export async function fetchCachedCurrencies(): Promise<CachedReferenceRecord[]> {
  return fetchCachedCollection("currencies:code_asc", "currencies", [
    orderBy("code", "asc"),
  ]);
}

export async function fetchCachedCountryCurrencies(): Promise<CachedReferenceRecord[]> {
  return fetchCachedCollection("countryCurrencies:all", "countryCurrencies");
}

export async function fetchCachedCategories(): Promise<CachedReferenceRecord[]> {
  return fetchCachedCollection("categories:createdAt_desc", "categories", [
    orderBy("createdAt", "desc"),
  ]);
}
