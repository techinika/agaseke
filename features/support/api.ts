import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  where,
} from "firebase/firestore";
import type { User } from "firebase/auth";
import { db } from "@/db/firebase";
import { fetchCachedCurrencies } from "@/lib/referenceCache";
import {
  getTransactionStatus,
  initiateCardPayment,
  initiateMomoPayment,
} from "@/lib/paymentsService";
import { normalizeRwandaPhone } from "@/lib/format/phone";
import { buildSupportConfig, transactionFromSnapshot } from "./utils";
import type { SupportConfig, TransactionSnapshot } from "./types";

const configCache = new Map<string, SupportConfig>();

export async function fetchSupportConfig(handle: string): Promise<SupportConfig> {
  const cached = configCache.get(handle);
  if (cached) return cached;

  const fallback = buildSupportConfig({});
  if (!db) return fallback;

  try {
    const creatorSnap = await getDoc(doc(db, "creators", handle));
    if (!creatorSnap.exists()) return fallback;

    const creator = creatorSnap.data();
    const currency = (creator.currency as string) || "";
    let minAmount: unknown;

    try {
      const currencies = await fetchCachedCurrencies();
      const match = currencies.find(
        (item) => (item.code as string) === currency,
      );
      minAmount = match?.minSupportAmount;
    } catch {
      // The creator currency is enough to pick a safe fallback.
    }

    const config = buildSupportConfig({ currency }, minAmount);
    configCache.set(handle, config);
    return config;
  } catch {
    return fallback;
  }
}

export interface SupportRequest {
  creatorHandle: string;
  amount: number;
  currency: string;
  phone?: string;
  message?: string;
  idempotencyKey: string;
  user?: User | null;
  anonymous?: boolean;
}

function basePayload(request: SupportRequest) {
  const isAnonymous = !request.user || Boolean(request.anonymous);
  return {
    type: "support" as const,
    creatorHandle: request.creatorHandle,
    amount: request.amount,
    currency: request.currency,
    message: request.message ?? "",
    idempotencyKey: request.idempotencyKey,
    ...(isAnonymous ? { anonymous: true } : {}),
  };
}

function identityPayload(request: SupportRequest) {
  const isAnonymous = !request.user || Boolean(request.anonymous);
  if (isAnonymous) return {};
  const email = request.user?.email?.trim() || undefined;
  const displayName = request.user?.displayName?.trim() || undefined;
  const displayParts = displayName ? displayName.split(/\s+/).filter(Boolean) : [];
  return {
    ...(email ? { email, buyerEmail: email } : {}),
    ...(displayName ? { buyerName: displayName } : {}),
    ...(displayParts[0] ? { firstName: displayParts[0] } : {}),
    ...(displayParts.length > 1 ? { lastName: displayParts.slice(1).join(" ") } : {}),
  };
}

export async function startMomoSupport(
  request: SupportRequest,
): Promise<{ ref: string; guestToken?: string }> {
  const phone = normalizeRwandaPhone(request.phone ?? "") || request.phone || "";
  const result = await initiateMomoPayment(
    { ...basePayload(request), ...identityPayload(request), phone },
    request.idempotencyKey,
  );
  return { ref: result.ref, ...(result.guestToken ? { guestToken: result.guestToken } : {}) };
}

export async function startCardSupport(request: SupportRequest): Promise<{
  ref: string;
  redirectUrl: string;
  guestToken?: string;
}> {
  const result = await initiateCardPayment(
    {
      ...basePayload(request),
      ...identityPayload(request),
    },
    request.idempotencyKey,
  );

  return {
    ref: result.merchant_reference || result.ref,
    redirectUrl: result.redirect_url,
    ...(result.guestToken ? { guestToken: result.guestToken } : {}),
  };
}

export function watchSupportTransaction(
  reference: string,
  onUpdate: (transaction: TransactionSnapshot) => void,
  onError?: (error: Error) => void,
): () => void {
  if (!db) {
    onError?.(new Error("Firebase is not configured"));
    return () => undefined;
  }

  const supportQuery = query(
    collection(db, "transactions"),
    where("ref", "==", reference),
  );

  return onSnapshot(
    supportQuery,
    (snapshot) => {
      if (snapshot.empty) return;
      const data = snapshot.docs[0].data();
      onUpdate(transactionFromSnapshot({ ...data, ref: data.ref ?? reference }));
    },
    (error) => onError?.(error),
  );
}

export async function pollSupportTransaction(
  reference: string,
): Promise<TransactionSnapshot | null> {
  try {
    const match = await getTransactionStatus(reference);
    if (!match) return null;
    return {
      ref: match.ref,
      status: match.status,
      amount: match.amount,
      currency: match.currency,
      type: match.type,
      anonymous: match.anonymous,
    };
  } catch {
    return null;
  }
}
