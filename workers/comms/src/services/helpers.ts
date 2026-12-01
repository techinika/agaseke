import * as jose from "jose";
import type { Env } from "../types";
import { auditedFetch } from "../audit";

function normalizePrivateKey(key: string): string {
  const cleaned = key.replace(/\\n/g, "\n");
  if (cleaned.includes("-----BEGIN PRIVATE KEY-----")) return cleaned;
  return `-----BEGIN PRIVATE KEY-----\n${cleaned}\n-----END PRIVATE KEY-----`;
}

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getFirestoreToken(env: Env): Promise<string | null> {
  if (cachedToken && Date.now() < cachedToken.expiresAt) return cachedToken.token;

  try {
    const now = Math.floor(Date.now() / 1000);
    const privateKey = await jose.importPKCS8(normalizePrivateKey(env.FIREBASE_PRIVATE_KEY), "RS256");

    const jwt = await new jose.SignJWT({
      iss: env.FIREBASE_CLIENT_EMAIL,
      sub: env.FIREBASE_CLIENT_EMAIL,
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
      scope: "https://www.googleapis.com/auth/datastore",
    })
      .setProtectedHeader({ alg: "RS256", kid: "" })
      .sign(privateKey);

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    });

    if (!res.ok) {
      const err = await res.text();
      console.error("Firestore OAuth error:", err);
      return null;
    }

    const data = (await res.json()) as { access_token: string; expires_in: number };
    cachedToken = { token: data.access_token, expiresAt: Date.now() + (data.expires_in - 60) * 1000 };
    return data.access_token;
  } catch (err) {
    console.error("getFirestoreToken error:", err);
    return null;
  }
}

async function firestoreFetch(env: Env, path: string): Promise<Record<string, unknown> | null> {
  const token = await getFirestoreToken(env);
  if (!token) return null;

  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`;
  const res = await auditedFetch(env, "GET", path, url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;

  return res.json() as Promise<Record<string, unknown>>;
}

type FirestoreFieldValue = {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  doubleValue?: number;
};

type FirestoreDoc = {
  fields?: Record<string, FirestoreFieldValue>;
};

async function firestoreRunQuery(
  env: Env,
  collectionId: string,
  fieldPath: string,
  value: { stringValue: string },
): Promise<Array<{ document?: FirestoreDoc }>> {
  const token = await getFirestoreToken(env);
  if (!token) return [];

  const path = `${collectionId}:runQuery`;
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents:runQuery`;
  const res = await auditedFetch(env, "POST", path, url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: "EQUAL",
            value,
          },
        },
      },
    }),
  });

  if (!res.ok) return [];
  return (await res.json()) as Array<{ document?: FirestoreDoc }>;
}

const SKIPPED_SUB_STATUSES = new Set([
  "pending",
  "initiated",
  "failed",
  "cancelled",
  "expired",
  "abandoned",
]);

function normalizeEmailCandidate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.includes("@")) return null;
  return trimmed;
}

export async function fetchProfileContact(
  uid: string,
  env: Env,
): Promise<{ email: string; displayName: string }> {
  if (!uid || uid === "anonymous" || !env?.FIREBASE_PROJECT_ID) {
    return { email: "", displayName: "" };
  }
  const profile = await firestoreFetch(env, `profiles/${uid}`);
  const fields = (profile?.fields || {}) as Record<string, FirestoreFieldValue>;
  return {
    email: normalizeEmailCandidate(fields.email?.stringValue) || "",
    displayName: (fields.displayName?.stringValue || "").trim(),
  };
}

export interface CreatorBrandingInfo {
  creatorHandle: string;
  creatorUid: string;
  creatorEmail: string;
  brandName: string;
  brandLogoUrl: string;
  supportThankYouMessage: string;
  supportThankYouEnabled: boolean;
}

export async function fetchCreatorBranding(
  creatorHandle: string,
  env: Env | undefined,
  data: Record<string, unknown> = {},
): Promise<CreatorBrandingInfo> {
  const cleanHandle = (creatorHandle || "").trim().replace(/^@+/, "");
  let docFields: Record<string, FirestoreFieldValue> = {};

  if (cleanHandle && env?.FIREBASE_PROJECT_ID && env?.FIREBASE_CLIENT_EMAIL && env?.FIREBASE_PRIVATE_KEY) {
    try {
      const creatorDoc = await firestoreFetch(env, `creators/${cleanHandle}`);
      if (creatorDoc?.fields) {
        docFields = creatorDoc.fields as Record<string, FirestoreFieldValue>;
      }
    } catch (err) {
      console.error("fetchCreatorBranding error:", err);
    }
  }

  const brandName =
    (typeof data.emailBrandName === "string" && data.emailBrandName.trim()) ||
    (docFields.emailBrandName?.stringValue || "").trim() ||
    (typeof data.senderName === "string" && data.senderName.trim()) ||
    (typeof data.creatorName === "string" && data.creatorName.trim()) ||
    (docFields.name?.stringValue || "").trim() ||
    cleanHandle ||
    "Creator";

  const brandLogoUrl =
    (typeof data.creatorLogoUrl === "string" && data.creatorLogoUrl.trim()) ||
    (typeof data.emailBrandLogo === "string" && data.emailBrandLogo.trim()) ||
    (docFields.emailBrandLogo?.stringValue || "").trim() ||
    (docFields.profilePicture?.stringValue || "").trim() ||
    "";

  const supportThankYouMessage =
    (typeof data.customMessage === "string" && data.customMessage.trim()) ||
    (typeof data.supportThankYouMessage === "string" && data.supportThankYouMessage.trim()) ||
    (docFields.supportThankYouMessage?.stringValue || "").trim() ||
    "";

  const docThankYouEnabled = docFields.supportThankYouEnabled?.booleanValue;
  const supportThankYouEnabled =
    typeof data.supportThankYouEnabled === "boolean"
      ? data.supportThankYouEnabled
      : docThankYouEnabled !== false;

  return {
    creatorHandle: cleanHandle,
    creatorUid:
      (typeof data.creatorUid === "string" && data.creatorUid.trim()) ||
      (docFields.uid?.stringValue || "").trim(),
    creatorEmail:
      (typeof data.creatorEmail === "string" && data.creatorEmail.trim()) ||
      (docFields.email?.stringValue || "").trim(),
    brandName,
    brandLogoUrl,
    supportThankYouMessage,
    supportThankYouEnabled,
  };
}

export interface ContentDocFallback {
  title: string;
  slug: string;
  htmlContent: string;
  description: string;
  coverUrl: string;
  type: string;
  isPrivate: boolean;
}

export async function fetchContentDoc(
  contentId: string,
  env: Env,
): Promise<ContentDocFallback | null> {
  if (!contentId || !env?.FIREBASE_PROJECT_ID) return null;
  try {
    const docData = await firestoreFetch(env, `creatorContent/${contentId}`);
    if (!docData?.fields) return null;
    const fields = docData.fields as Record<string, FirestoreFieldValue>;
    return {
      title: fields.title?.stringValue || "",
      slug: fields.slug?.stringValue || "",
      htmlContent: fields.htmlContent?.stringValue || "",
      description: fields.shortDescription?.stringValue || fields.description?.stringValue || "",
      coverUrl: fields.coverUrl?.stringValue || fields.contentUrl?.stringValue || "",
      type: fields.type?.stringValue || "",
      isPrivate: Boolean(fields.isPrivate?.booleanValue),
    };
  } catch (err) {
    console.error("fetchContentDoc error:", err);
    return null;
  }
}

export async function fetchSupporters(
  creatorId: string,
  env: Env,
  options?: { creatorUid?: string; creatorHandle?: string },
): Promise<{ emails: string[]; names: Record<string, string> }> {
  const empty = { emails: [], names: {} };
  const handle = (options?.creatorHandle || creatorId || "").trim();
  const uid = (options?.creatorUid || "").trim();
  if (!handle && !uid) return empty;

  try {
    const queries: Array<Promise<Array<{ document?: FirestoreDoc }>>> = [];
    if (handle) {
      queries.push(
        firestoreRunQuery(env, "supportedCreators", "creatorId", { stringValue: handle }),
      );
      queries.push(
        firestoreRunQuery(env, "communitySubscriptions", "creatorHandle", {
          stringValue: handle,
        }),
      );
    }
    if (uid && uid !== handle) {
      queries.push(
        firestoreRunQuery(env, "supportedCreators", "creatorId", { stringValue: uid }),
      );
    }

    const queryResults = await Promise.all(queries);
    const supportDocs: FirestoreDoc[] = [];
    const subscriptionDocs: FirestoreDoc[] = [];

    if (handle) {
      supportDocs.push(
        ...(queryResults[0] || []).flatMap((r) => (r.document ? [r.document] : [])),
      );
      subscriptionDocs.push(
        ...(queryResults[1] || []).flatMap((r) => (r.document ? [r.document] : [])),
      );
      if (uid && uid !== handle && queryResults[2]) {
        supportDocs.push(
          ...queryResults[2].flatMap((r) => (r.document ? [r.document] : [])),
        );
      }
    } else if (uid && queryResults[0]) {
      supportDocs.push(
        ...queryResults[0].flatMap((r) => (r.document ? [r.document] : [])),
      );
    }

    const emails: string[] = [];
    const names: Record<string, string> = {};
    const seenEmails = new Set<string>();
    const profileUids = new Set<string>();

    const recordRecipient = (rawEmail: unknown, rawName: unknown) => {
      const email = normalizeEmailCandidate(rawEmail);
      if (!email) return;
      const lower = email.toLowerCase();
      const displayName =
        (typeof rawName === "string" && rawName.trim()) || email.split("@")[0] || "there";
      if (!seenEmails.has(lower)) {
        seenEmails.add(lower);
        emails.push(email);
        names[email] = displayName;
      } else if (names[email] === email.split("@")[0] && displayName) {
        names[email] = displayName;
      }
    };

    for (const doc of supportDocs) {
      const fields = doc.fields || {};
      const directEmail =
        fields.supporterEmail?.stringValue ||
        fields.buyerEmail?.stringValue ||
        fields.email?.stringValue;
      const directName = fields.supporterName?.stringValue || fields.buyerName?.stringValue;
      if (directEmail) {
        recordRecipient(directEmail, directName);
      }
      const supporterUid = fields.supporterId?.stringValue;
      if (supporterUid && supporterUid !== "anonymous") {
        profileUids.add(supporterUid);
      }
    }

    for (const doc of subscriptionDocs) {
      const fields = doc.fields || {};
      const status = (fields.status?.stringValue || "").trim().toLowerCase();
      if (status && SKIPPED_SUB_STATUSES.has(status)) {
        continue;
      }
      const subEmail = fields.userEmail?.stringValue || fields.email?.stringValue;
      const subName = fields.userName?.stringValue;
      if (subEmail) {
        recordRecipient(subEmail, subName);
      }
      const userUid = fields.userId?.stringValue;
      if (userUid && userUid !== "anonymous") {
        profileUids.add(userUid);
      }
    }

    if (profileUids.size > 0) {
      const resolvedProfiles = await Promise.all(
        Array.from(profileUids).map((profileUid) => fetchProfileContact(profileUid, env)),
      );
      for (const profile of resolvedProfiles) {
        if (profile.email) {
          recordRecipient(profile.email, profile.displayName);
        }
      }
    }

    console.log("[comms] fetchSupporters resolved", {
      creatorId: handle || uid,
      emailCount: emails.length,
      uidCount: profileUids.size,
      subDocsCount: subscriptionDocs.length,
      emails: emails.slice(0, 20),
    });

    return { emails, names };
  } catch (err) {
    console.error("fetchSupporters error:", err);
    return empty;
  }
}

export async function fetchCreatorEmail(
  creatorId: string,
  env: Env,
  creatorHandle?: string,
): Promise<string> {
  try {
    let uid = creatorId;
    if (!uid && creatorHandle) {
      const creatorDoc = await firestoreFetch(env, `creators/${creatorHandle}`);
      const creatorFields = creatorDoc?.fields as
        | Record<string, { stringValue?: string }>
        | undefined;
      uid = creatorFields?.uid?.stringValue || "";
    }
    if (!uid) return "";

    const data = await firestoreFetch(env, `profiles/${uid}`);
    if (!data) return "";

    const fields = data.fields as Record<string, { stringValue?: string }> | undefined;
    return fields?.email?.stringValue || "";
  } catch (err) {
    console.error("fetchCreatorEmail error:", err);
    return "";
  }
}

export interface CreatorOwnerRecord {
  handle: string;
  uid: string;
  email: string;
  name: string;
}

export async function isAdminUser(uid: string, env: Env): Promise<boolean> {
  if (!uid || !env?.FIREBASE_PROJECT_ID) return false;
  try {
    const profile = await firestoreFetch(env, `profiles/${uid}`);
    const fields = (profile?.fields || {}) as Record<string, FirestoreFieldValue>;
    return fields.isAdmin?.booleanValue === true;
  } catch (err) {
    console.error("isAdminUser check failed:", err);
    return false;
  }
}

export async function fetchCreatorRecord(
  env: Env,
  options: { creatorHandle?: string; creatorUid?: string },
): Promise<CreatorOwnerRecord | null> {
  if (!env?.FIREBASE_PROJECT_ID) return null;
  const cleanHandle = (options.creatorHandle || "").trim().replace(/^@+/, "");
  try {
    if (cleanHandle) {
      const doc = await firestoreFetch(env, `creators/${encodeURIComponent(cleanHandle)}`);
      if (doc?.fields) {
        const fields = doc.fields as Record<string, FirestoreFieldValue>;
        return {
          handle: cleanHandle,
          uid: (fields.uid?.stringValue || "").trim(),
          email: (fields.email?.stringValue || "").trim(),
          name: (fields.name?.stringValue || "").trim(),
        };
      }
    }

    const uid = (options.creatorUid || "").trim();
    if (uid) {
      const results = await firestoreRunQuery(env, "creators", "uid", {
        stringValue: uid,
      });
      const firstDoc = results.find((r) => r.document?.fields) as
        | { document?: FirestoreDoc & { name?: string } }
        | undefined;
      if (firstDoc?.document?.fields) {
        const docName = String(firstDoc.document.name || "");
        const handle = docName.split("/").pop() || "";
        const fields = firstDoc.document.fields;
        return {
          handle,
          uid: (fields.uid?.stringValue || uid).trim(),
          email: (fields.email?.stringValue || "").trim(),
          name: (fields.name?.stringValue || "").trim(),
        };
      }
    }
  } catch (err) {
    console.error("fetchCreatorRecord error:", err);
  }
  return null;
}
