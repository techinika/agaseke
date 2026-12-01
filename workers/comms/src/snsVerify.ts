import * as jose from "jose";

const SNS_CERT_URL_REGEX =
  /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com(?:\.cn)?\/[A-Za-z0-9/_.-]+\.pem$/i;

const certKeyCache = new Map<string, CryptoKey>();

export function timingSafeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  const len = Math.max(aBytes.byteLength, bBytes.byteLength);
  let diff = aBytes.byteLength ^ bBytes.byteLength;
  for (let i = 0; i < len; i++) {
    const ba = i < aBytes.byteLength ? aBytes[i] : 0;
    const bb = i < bBytes.byteLength ? bBytes[i] : 0;
    diff |= ba ^ bb;
  }
  return diff === 0;
}

function buildSnsCanonicalString(payload: Record<string, unknown>): string | null {
  const type = String(payload.Type || "");
  const fields =
    type === "Notification"
      ? ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
      : type === "SubscriptionConfirmation" || type === "UnsubscribeConfirmation"
        ? ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"]
        : null;

  if (!fields) return null;

  const lines: string[] = [];
  for (const field of fields) {
    const value = payload[field];
    if (typeof value === "string") {
      lines.push(field, value);
    }
  }
  return `${lines.join("\n")}\n`;
}

function base64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function verifyAwsSnsSignature(
  payload: Record<string, unknown>,
): Promise<boolean> {
  const certUrl = typeof payload.SigningCertURL === "string" ? payload.SigningCertURL.trim() : "";
  const signatureB64 = typeof payload.Signature === "string" ? payload.Signature.trim() : "";
  const sigVersion = String(payload.SignatureVersion || "1");

  if (!certUrl || !signatureB64 || !SNS_CERT_URL_REGEX.test(certUrl)) {
    return false;
  }
  if (sigVersion !== "1" && sigVersion !== "2") {
    return false;
  }

  const canonical = buildSnsCanonicalString(payload);
  if (!canonical) return false;

  try {
    let key = certKeyCache.get(certUrl);
    if (!key) {
      const res = await fetch(certUrl, {
        headers: { Accept: "application/x-pem-file, text/plain" },
      });
      if (!res.ok) return false;
      const pem = await res.text();
      const alg = sigVersion === "2" ? "RS256" : "RS1";
      // jose.importX509 parses PEM X.509 certificates to extract the RSA SPKI public key
      const imported = await jose.importX509(pem, alg, { extractable: true });
      const spki = await crypto.subtle.exportKey("spki", imported as CryptoKey);
      key = await crypto.subtle.importKey(
        "spki",
        spki,
        {
          name: "RSASSA-PKCS1-v1_5",
          hash: sigVersion === "2" ? "SHA-256" : "SHA-1",
        },
        false,
        ["verify"],
      );
      certKeyCache.set(certUrl, key);
    }

    const signatureBytes = base64ToUint8Array(signatureB64);
    const dataBytes = new TextEncoder().encode(canonical);
    return await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      signatureBytes as BufferSource,
      dataBytes as BufferSource,
    );
  } catch (err) {
    console.error("SNS signature verification failed:", err);
    return false;
  }
}
