export interface SupporterCountInput {
  supporterUids?: Record<string, unknown> | string[] | null;
  supportedRows?: Array<Record<string, unknown>>;
  communitySubscriptions?: Array<Record<string, unknown>>;
}

function normalizeEmail(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

function normalizePhone(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const digits = raw.replace(/\D+/g, "");
  if (digits.length < 7) return "";
  return digits.length > 9 ? digits.slice(-9) : digits;
}

function resolvePersonKey(row: Record<string, unknown>): string | null {
  for (const field of ["supporterId", "userId", "buyerId", "uid"]) {
    const val = row[field];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed && trimmed !== "anonymous") {
        return `uid:${trimmed}`;
      }
    }
  }

  for (const field of ["supporterEmail", "userEmail", "buyerEmail", "email"]) {
    const email = normalizeEmail(row[field]);
    if (email && email.includes("@")) {
      return `email:${email}`;
    }
  }

  for (const field of ["supporterPhoneNumber", "phone", "phoneNumber"]) {
    const phone = normalizePhone(row[field]);
    if (phone) {
      return `phone:${phone}`;
    }
  }

  if (typeof row.id === "string" && row.id.trim()) {
    return `row:${row.id.trim()}`;
  }
  return null;
}

export function countUniqueSupporters(input: SupporterCountInput): number {
  const uniqueKeys = new Set<string>();

  if (Array.isArray(input.supporterUids)) {
    for (const uid of input.supporterUids) {
      if (typeof uid === "string" && uid.trim() && uid.trim() !== "anonymous") {
        uniqueKeys.add(`uid:${uid.trim()}`);
      }
    }
  } else if (input.supporterUids && typeof input.supporterUids === "object") {
    for (const [uid, active] of Object.entries(input.supporterUids)) {
      if (active && uid && uid !== "anonymous") {
        uniqueKeys.add(`uid:${uid.trim()}`);
      }
    }
  }

  for (const row of input.supportedRows ?? []) {
    const key = resolvePersonKey(row);
    if (key) uniqueKeys.add(key);
  }

  for (const sub of input.communitySubscriptions ?? []) {
    const status = typeof sub.status === "string" ? sub.status.toLowerCase() : "";
    if (status && status !== "active" && status !== "expired" && status !== "cancelled") {
      // Skip unconfirmed pending checkouts that never paid
      continue;
    }
    const key = resolvePersonKey(sub);
    if (key) uniqueKeys.add(key);
  }

  return uniqueKeys.size;
}
