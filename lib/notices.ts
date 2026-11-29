export type NoticeAudience = "all" | "creators";

export type NoticeActionType = "dismiss" | "link";

export type NoticeDurationPreset =
  | "24h"
  | "3d"
  | "7d"
  | "14d"
  | "30d"
  | "never"
  | "custom";

export interface SystemNotice {
  id: string;
  title: string;
  description: string;
  actionType: NoticeActionType;
  actionLabel: string;
  actionUrl: string | null;
  audience: NoticeAudience;
  active: boolean;
  durationPreset: NoticeDurationPreset;
  expiresAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  createdBy?: string | null;
}

const PRESET_HOURS: Record<Exclude<NoticeDurationPreset, "never" | "custom">, number> = {
  "24h": 24,
  "3d": 72,
  "7d": 168,
  "14d": 336,
  "30d": 720,
};

export const NOTICE_DURATION_OPTIONS: Array<{
  value: NoticeDurationPreset;
  label: string;
}> = [
  { value: "24h", label: "24 hours" },
  { value: "3d", label: "3 days" },
  { value: "7d", label: "7 days" },
  { value: "14d", label: "14 days" },
  { value: "30d", label: "30 days" },
  { value: "never", label: "Until turned off" },
  { value: "custom", label: "Custom date & time" },
];

/**
 * Allows only relative site paths (`/foo`) or http(s) URLs. Rejects `//...`,
 * `javascript:`, `data:`, `vbscript:`, or malformed URLs.
 */
export function sanitizeNoticeUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return null;
    if (/[\s<>"'`\\]/.test(trimmed)) return null;
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function computeNoticeExpiresAt(
  preset: NoticeDurationPreset,
  customExpiresAt?: string | null,
  now: Date = new Date(),
): string | null {
  if (preset === "never") return null;
  if (preset === "custom") {
    if (!customExpiresAt) return null;
    const ms = Date.parse(customExpiresAt);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toISOString();
  }
  const hours = PRESET_HOURS[preset];
  if (!hours) return null;
  return new Date(now.getTime() + hours * 3_600_000).toISOString();
}

export function isNoticeExpired(expiresAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!expiresAt) return false;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return false;
  return ms <= nowMs;
}

export function isNoticeVisibleToUser(
  notice: Pick<SystemNotice, "id" | "active" | "audience" | "expiresAt">,
  options: {
    isCreator: boolean;
    dismissedIds?: Set<string>;
    nowMs?: number;
  },
): boolean {
  if (!notice.active) return false;
  if (isNoticeExpired(notice.expiresAt, options.nowMs ?? Date.now())) return false;
  if (notice.audience === "creators" && !options.isCreator) return false;
  if (options.dismissedIds?.has(notice.id)) return false;
  return true;
}

export function parseFirestoreIso(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === "object") {
    const obj = value as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof obj.toDate === "function") {
      const d = obj.toDate();
      return Number.isFinite(d.getTime()) ? d.toISOString() : null;
    }
    const secs = typeof obj.seconds === "number" ? obj.seconds : obj._seconds;
    if (typeof secs === "number" && Number.isFinite(secs)) {
      return new Date(secs * 1000).toISOString();
    }
  }
  return null;
}

export function serializeNoticeDoc(
  id: string,
  data: Record<string, unknown>,
): SystemNotice {
  const audience: NoticeAudience =
    data.audience === "creators" ? "creators" : "all";
  const actionType: NoticeActionType =
    data.actionType === "link" ? "link" : "dismiss";
  const actionUrl =
    actionType === "link" ? sanitizeNoticeUrl(data.actionUrl) : null;
  const durationPreset =
    typeof data.durationPreset === "string" &&
    (["24h", "3d", "7d", "14d", "30d", "never", "custom"] as const).includes(
      data.durationPreset as NoticeDurationPreset,
    )
      ? (data.durationPreset as NoticeDurationPreset)
      : data.expiresAt
        ? "custom"
        : "never";

  return {
    id,
    title: typeof data.title === "string" ? data.title : "",
    description: typeof data.description === "string" ? data.description : "",
    actionType: actionType === "link" && actionUrl ? "link" : "dismiss",
    actionLabel:
      typeof data.actionLabel === "string" && data.actionLabel.trim()
        ? data.actionLabel.trim()
        : actionType === "link"
          ? "Learn more"
          : "Got it",
    actionUrl,
    audience,
    active: data.active !== false,
    durationPreset,
    expiresAt: parseFirestoreIso(data.expiresAt),
    createdAt: parseFirestoreIso(data.createdAt),
    updatedAt: parseFirestoreIso(data.updatedAt),
    createdBy: typeof data.createdBy === "string" ? data.createdBy : null,
  };
}
