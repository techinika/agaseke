export const MAX_POST_IMAGES = 3;

/**
 * Normalizes a post's `contentUrl` field (which may be a single URL/key string,
 * an array of URLs/keys, or null/undefined) into a clean array of non-empty strings.
 */
export function normalizePostImages(contentUrl: unknown): string[] {
  if (typeof contentUrl === "string") {
    const trimmed = contentUrl.trim();
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(contentUrl)) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of contentUrl) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
    return out;
  }
  return [];
}

/**
 * Serializes 0–3 image values back to the Firestore shape:
 * - 0 images -> `null`
 * - 1 image -> `string` (preserves backward compatibility with single-image posts)
 * - 2–3 images -> `string[]`
 */
export function serializePostImages(urls: string[]): string | string[] | null {
  const clean = normalizePostImages(urls).slice(0, MAX_POST_IMAGES);
  if (clean.length === 0) return null;
  if (clean.length === 1) return clean[0];
  return clean;
}

/**
 * Returns the primary/cover image string from `coverUrl` or `contentUrl`
 * (picking the first entry when `contentUrl` is an array).
 */
export function primaryPostImageUrl(
  contentUrl: unknown,
  coverUrl?: unknown,
): string | null {
  if (typeof coverUrl === "string" && coverUrl.trim()) {
    return coverUrl.trim();
  }
  const images = normalizePostImages(contentUrl);
  return images[0] ?? null;
}
