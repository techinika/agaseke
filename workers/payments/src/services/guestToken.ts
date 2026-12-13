export function generateGuestToken(): string {
  return `${crypto.randomUUID()}-${crypto.randomUUID()}`;
}

export async function hashGuestToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyGuestTokenHash(
  token: string | null | undefined,
  expectedHash: string | null | undefined,
): Promise<boolean> {
  const trimmedToken = typeof token === "string" ? token.trim() : "";
  const trimmedHash = typeof expectedHash === "string" ? expectedHash.trim().toLowerCase() : "";
  if (!trimmedToken || !/^[a-f0-9]{64}$/.test(trimmedHash)) {
    return false;
  }
  const actualHash = await hashGuestToken(trimmedToken);
  return constantTimeHexEqual(actualHash, trimmedHash);
}
