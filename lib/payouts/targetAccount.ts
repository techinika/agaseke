import {
  getPreferredPayoutMethod,
  normalizePayoutMethods,
  type PayoutMethod,
} from "./methods";

export interface ResolvedTargetPayoutAccount {
  accountNumber: string;
  accountName: string;
  bankName: string;
  payoutPreference: "bank" | "momo";
  providerLabel: string;
  swiftCode: string;
  isFromVerification: boolean;
  methodId?: string;
  payoutCurrency?: string;
  routingCode?: string;
  iban?: string;
  bankCountry?: string;
  bankCity?: string;
  bankAddress?: string;
  intermediarySwift?: string;
  phoneCode?: string;
  methodCount?: number;
}

function cleanStr(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function resolvedFromMethod(
  method: PayoutMethod,
  methodCount: number,
  payoutCurrency: string,
): ResolvedTargetPayoutAccount {
  if (method.type === "bank" && method.bank) {
    const accountNumber =
      cleanStr(method.bank.accountNumber) || cleanStr(method.bank.iban);
    const bankName = cleanStr(method.bank.bankName);
    const swiftCode = cleanStr(method.bank.swiftBic).toUpperCase();
    const routingCode = cleanStr(method.bank.routingCode);
    const iban = cleanStr(method.bank.iban).toUpperCase();
    const bankCountry = cleanStr(method.bank.bankCountry).toUpperCase();
    const bankCity = cleanStr(method.bank.bankCity);
    const bankAddress = cleanStr(method.bank.bankAddress);
    const intermediarySwift = cleanStr(method.bank.intermediarySwift).toUpperCase();

    return {
      accountNumber,
      accountName: cleanStr(method.bank.accountHolderName),
      bankName,
      payoutPreference: "bank",
      providerLabel: bankName || "Bank Account",
      swiftCode,
      isFromVerification: true,
      methodId: method.id,
      ...(payoutCurrency ? { payoutCurrency } : {}),
      ...(routingCode ? { routingCode } : {}),
      ...(iban ? { iban } : {}),
      ...(bankCountry ? { bankCountry } : {}),
      ...(bankCity ? { bankCity } : {}),
      ...(bankAddress ? { bankAddress } : {}),
      ...(intermediarySwift ? { intermediarySwift } : {}),
      methodCount,
    };
  }

  const momo = method.mobileMoney;
  const provider = cleanStr(momo?.provider) || "Mobile Money";
  const accountNumber =
    cleanStr(momo?.fullPhoneNumber) || cleanStr(momo?.phoneNumber);
  const phoneCode = cleanStr(momo?.phoneCode);

  return {
    accountNumber,
    accountName: cleanStr(momo?.accountName),
    bankName: provider,
    payoutPreference: "momo",
    providerLabel: provider,
    swiftCode: "",
    isFromVerification: true,
    methodId: method.id,
    ...(payoutCurrency ? { payoutCurrency } : {}),
    ...(phoneCode ? { phoneCode } : {}),
    methodCount,
  };
}

/**
 * Resolves the creator's most preferred payout destination for withdrawals.
 * - Prefers updated multi-method payout options (`payoutMethods` + `preferredPayoutMethodId`)
 *   when present on the verified creator profile or approved verification request.
 * - Preserves legacy KYC/onboarding resolution untouched for already-verified creators
 *   who have not yet updated their payout services.
 */
export function resolveTargetPayoutAccount(
  creator: Record<string, unknown> | null | undefined,
  verificationRequest?: Record<string, unknown> | null,
): ResolvedTargetPayoutAccount {
  const isVerified = creator?.verified === true;
  const reqStatus = cleanStr(verificationRequest?.status).toLowerCase();
  const canUseRequest =
    Boolean(verificationRequest) &&
    (reqStatus === "approved" || (isVerified && reqStatus !== "rejected"));

  const creatorPayoutCurrency = cleanStr(
    creator?.verifiedPayoutCurrency ?? creator?.payoutCurrency,
  ).toUpperCase();
  const reqPayoutCurrency = canUseRequest
    ? cleanStr(verificationRequest?.payoutCurrency).toUpperCase()
    : "";
  const resolvedPayoutCurrency = creatorPayoutCurrency || reqPayoutCurrency;

  const creatorMethods = normalizePayoutMethods(
    creator?.payoutMethods,
    creator?.preferredPayoutMethodId,
  );
  if (creatorMethods.length > 0 && (isVerified || !canUseRequest || Boolean(creator?.payoutMethodsUpdatedAt))) {
    const preferred = getPreferredPayoutMethod(
      creatorMethods,
      creator?.preferredPayoutMethodId,
    );
    if (preferred) {
      return resolvedFromMethod(
        preferred,
        creatorMethods.length,
        resolvedPayoutCurrency,
      );
    }
  }

  if (canUseRequest) {
    const reqMethods = normalizePayoutMethods(
      verificationRequest?.payoutMethods,
      verificationRequest?.preferredPayoutMethodId,
    );
    if (reqMethods.length > 0) {
      const preferred = getPreferredPayoutMethod(
        reqMethods,
        verificationRequest?.preferredPayoutMethodId,
      );
      if (preferred) {
        return resolvedFromMethod(
          preferred,
          reqMethods.length,
          resolvedPayoutCurrency,
        );
      }
    }
  }

  const reqAccount = canUseRequest ? cleanStr(verificationRequest?.accountNumber) : "";
  const reqName = canUseRequest ? cleanStr(verificationRequest?.accountName) : "";
  const reqBank = canUseRequest ? cleanStr(verificationRequest?.bankName) : "";
  const reqPref = canUseRequest
    ? cleanStr(verificationRequest?.payoutPreference).toLowerCase()
    : "";
  const reqSwift = canUseRequest ? cleanStr(verificationRequest?.swiftCode) : "";

  const verifiedCreatorAccount = isVerified
    ? cleanStr(creator?.verifiedAccountNumber)
    : "";
  const verifiedCreatorName = isVerified
    ? cleanStr(creator?.verifiedAccountName)
    : "";
  const verifiedCreatorBank = isVerified
    ? cleanStr(creator?.verifiedBankName)
    : "";
  const verifiedCreatorPref = isVerified
    ? cleanStr(creator?.verifiedPayoutPreference).toLowerCase()
    : "";
  const verifiedCreatorSwift = isVerified
    ? cleanStr(creator?.verifiedSwiftCode)
    : "";

  const rawPref =
    reqPref ||
    verifiedCreatorPref ||
    cleanStr(creator?.payoutPreference).toLowerCase();
  const payoutPreference: "bank" | "momo" = rawPref === "bank" ? "bank" : "momo";

  const accountNumber =
    reqAccount || verifiedCreatorAccount || cleanStr(creator?.payoutNumber);
  const accountName = reqName || verifiedCreatorName || "";
  const bankName = reqBank || verifiedCreatorBank || "";
  const swiftCode = reqSwift || verifiedCreatorSwift || "";

  const fallbackNetwork = cleanStr(creator?.network);
  const providerLabel =
    bankName ||
    fallbackNetwork ||
    (payoutPreference === "bank" ? "Bank Account" : "Mobile Money");

  const isFromVerification = Boolean(reqAccount || verifiedCreatorAccount);

  return {
    accountNumber,
    accountName,
    bankName,
    payoutPreference,
    providerLabel,
    swiftCode,
    isFromVerification,
    ...(resolvedPayoutCurrency ? { payoutCurrency: resolvedPayoutCurrency } : {}),
  };
}
