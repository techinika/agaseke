export type PayoutMethodType = "bank" | "mobile_money";

export interface CountryOptionRecord {
  id?: string;
  code: string;
  name: string;
  flag?: string;
  phoneCode?: string;
}

export interface BankPayoutDetails {
  accountHolderName: string;
  bankName: string;
  accountNumber: string;
  iban?: string;
  swiftBic: string;
  routingCode?: string;
  bankCountry: string;
  bankCity?: string;
  bankAddress?: string;
  intermediarySwift?: string;
}

export interface MobileMoneyPayoutDetails {
  provider: string;
  accountName: string;
  phoneCode: string;
  phoneNumber: string;
  fullPhoneNumber: string;
}

export interface PayoutMethod {
  id: string;
  type: PayoutMethodType;
  isPreferred: boolean;
  label?: string;
  bank?: BankPayoutDetails;
  mobileMoney?: MobileMoneyPayoutDetails;
}

export interface PayoutMethodValidationResult {
  valid: boolean;
  errorsById: Record<string, Record<string, string>>;
  formError?: string;
}

const SWIFT_BIC_RE = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;

function cleanStr(value: unknown, maxLen = 200): string {
  return typeof value === "string" ? value.trim().slice(0, maxLen) : "";
}

export function normalizeDialCode(raw: unknown): string {
  if (typeof raw !== "string" && typeof raw !== "number") return "";
  const trimmed = String(raw).trim();
  if (!trimmed) return "";
  const stripped = trimmed.replace(/^\+/, "").replace(/^00/, "").replace(/\D/g, "");
  return stripped ? `+${stripped}` : "";
}

export function normalizeSubscriberDigits(raw: unknown): string {
  if (typeof raw !== "string" && typeof raw !== "number") return "";
  return String(raw).replace(/\D/g, "");
}

export function buildFullPhoneNumber(phoneCode: string, phoneNumber: string): string {
  const code = normalizeDialCode(phoneCode);
  const digits = normalizeSubscriberDigits(phoneNumber);
  if (!digits) return "";
  if (!code) return digits;
  const codeDigits = code.slice(1);
  if (digits.startsWith(codeDigits) && digits.length >= codeDigits.length + 6) {
    return `+${digits}`;
  }
  const localDigits = digits.startsWith("0") ? digits.slice(1) : digits;
  return `${code}${localDigits}`;
}

export function resolveCountryFromDbList(
  value: string,
  countries: CountryOptionRecord[],
): CountryOptionRecord | undefined {
  const clean = cleanStr(value, 120);
  if (!clean || countries.length === 0) return undefined;
  const upper = clean.toUpperCase();
  const lower = clean.toLowerCase();
  return (
    countries.find((c) => cleanStr(c.code, 16).toUpperCase() === upper) ??
    countries.find((c) => cleanStr(c.name, 120).toLowerCase() === lower) ??
    countries.find((c) => cleanStr(c.id, 64).toUpperCase() === upper)
  );
}

export function doesPhoneCodeMatchCountry(
  phoneCode: string,
  country: CountryOptionRecord | null | undefined,
): {
  matched: boolean;
  expectedCode: string;
  chosenCode: string;
  reason?: string;
} {
  const chosenCode = normalizeDialCode(phoneCode);
  const expectedCode = normalizeDialCode(country?.phoneCode);

  if (!country) {
    return {
      matched: false,
      expectedCode,
      chosenCode,
      reason: "Select your country first.",
    };
  }

  if (!chosenCode) {
    return {
      matched: false,
      expectedCode,
      chosenCode,
      reason: expectedCode
        ? `Select phone code ${expectedCode} to match ${country.name}.`
        : "Select a phone code for your mobile money number.",
    };
  }

  if (expectedCode && chosenCode !== expectedCode) {
    return {
      matched: false,
      expectedCode,
      chosenCode,
      reason: `Phone code (${chosenCode}) must match ${country.name} (${expectedCode}).`,
    };
  }

  return {
    matched: true,
    expectedCode,
    chosenCode,
  };
}

export function createEmptyPayoutMethod(
  type: PayoutMethodType = "bank",
  options: {
    id?: string;
    isPreferred?: boolean;
    countryCode?: string;
    phoneCode?: string;
  } = {},
): PayoutMethod {
  const id =
    options.id ||
    `pm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const countryCode = cleanStr(options.countryCode, 16).toUpperCase();
  const phoneCode = normalizeDialCode(options.phoneCode);

  if (type === "mobile_money") {
    return {
      id,
      type: "mobile_money",
      isPreferred: Boolean(options.isPreferred),
      mobileMoney: {
        provider: "",
        accountName: "",
        phoneCode,
        phoneNumber: "",
        fullPhoneNumber: "",
      },
    };
  }

  return {
    id,
    type: "bank",
    isPreferred: Boolean(options.isPreferred),
    bank: {
      accountHolderName: "",
      bankName: "",
      accountNumber: "",
      iban: "",
      swiftBic: "",
      routingCode: "",
      bankCountry: countryCode,
      bankCity: "",
      bankAddress: "",
      intermediarySwift: "",
    },
  };
}

export function normalizePayoutMethodType(raw: unknown): PayoutMethodType {
  const lower = cleanStr(raw, 40).toLowerCase();
  if (lower === "bank" || lower === "bank_transfer" || lower === "bank-transfer") {
    return "bank";
  }
  return "mobile_money";
}

export function normalizePayoutMethods(
  rawMethods: unknown,
  preferredId?: unknown,
): PayoutMethod[] {
  if (!Array.isArray(rawMethods)) return [];

  const sanitized: PayoutMethod[] = [];
  const seenIds = new Set<string>();

  rawMethods.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const rec = item as Record<string, unknown>;
    const type = normalizePayoutMethodType(rec.type);
    let id = cleanStr(rec.id, 64) || `pm_${index + 1}`;
    if (seenIds.has(id)) id = `${id}_${index + 1}`;
    seenIds.add(id);

    const isPreferred = Boolean(rec.isPreferred);
    const label = cleanStr(rec.label, 80);

    if (type === "bank") {
      const bankRaw =
        rec.bank && typeof rec.bank === "object"
          ? (rec.bank as Record<string, unknown>)
          : rec;
      const bankCountry = cleanStr(
        bankRaw.bankCountry ?? bankRaw.country,
        16,
      ).toUpperCase();
      const swiftBic = cleanStr(
        bankRaw.swiftBic ?? bankRaw.swiftCode,
        20,
      ).toUpperCase();
      const accountNumber = cleanStr(bankRaw.accountNumber, 80);
      const iban = cleanStr(bankRaw.iban, 80).toUpperCase();
      const intermediarySwift = cleanStr(
        bankRaw.intermediarySwift,
        20,
      ).toUpperCase();

      sanitized.push({
        id,
        type: "bank",
        isPreferred,
        ...(label ? { label } : {}),
        bank: {
          accountHolderName: cleanStr(
            bankRaw.accountHolderName ?? bankRaw.accountName,
            160,
          ),
          bankName: cleanStr(bankRaw.bankName, 160),
          accountNumber,
          ...(iban ? { iban } : {}),
          swiftBic: swiftBic === "N/A" ? "" : swiftBic,
          ...(cleanStr(bankRaw.routingCode, 60)
            ? { routingCode: cleanStr(bankRaw.routingCode, 60) }
            : {}),
          bankCountry,
          ...(cleanStr(bankRaw.bankCity, 120)
            ? { bankCity: cleanStr(bankRaw.bankCity, 120) }
            : {}),
          ...(cleanStr(bankRaw.bankAddress, 240)
            ? { bankAddress: cleanStr(bankRaw.bankAddress, 240) }
            : {}),
          ...(intermediarySwift ? { intermediarySwift } : {}),
        },
      });
    } else {
      const momoRaw =
        rec.mobileMoney && typeof rec.mobileMoney === "object"
          ? (rec.mobileMoney as Record<string, unknown>)
          : rec;
      const phoneCode = normalizeDialCode(momoRaw.phoneCode);
      const rawPhone = cleanStr(
        momoRaw.phoneNumber ?? momoRaw.accountNumber,
        40,
      );
      const fullPhone =
        cleanStr(momoRaw.fullPhoneNumber, 40) ||
        buildFullPhoneNumber(phoneCode, rawPhone) ||
        rawPhone;

      sanitized.push({
        id,
        type: "mobile_money",
        isPreferred,
        ...(label ? { label } : {}),
        mobileMoney: {
          provider: cleanStr(momoRaw.provider ?? momoRaw.bankName, 120),
          accountName: cleanStr(momoRaw.accountName, 160),
          phoneCode,
          phoneNumber: rawPhone,
          fullPhoneNumber: fullPhone,
        },
      });
    }
  });

  if (sanitized.length === 0) return [];

  const targetPreferredId = cleanStr(preferredId, 64);
  const preferredIndex =
    (targetPreferredId
      ? sanitized.findIndex((m) => m.id === targetPreferredId)
      : -1) !== -1
      ? sanitized.findIndex((m) => m.id === targetPreferredId)
      : sanitized.findIndex((m) => m.isPreferred);

  const chosenIndex = preferredIndex >= 0 ? preferredIndex : 0;
  return sanitized.map((m, idx) => ({
    ...m,
    isPreferred: idx === chosenIndex,
  }));
}

export function getPreferredPayoutMethod(
  methods: PayoutMethod[],
  preferredId?: unknown,
): PayoutMethod | null {
  if (!Array.isArray(methods) || methods.length === 0) return null;
  const targetId = cleanStr(preferredId, 64);
  if (targetId) {
    const byId = methods.find((m) => m.id === targetId);
    if (byId) return byId;
  }
  return methods.find((m) => m.isPreferred) ?? methods[0] ?? null;
}

export function validatePayoutMethods(
  methods: PayoutMethod[],
  selectedCountry: CountryOptionRecord | null | undefined,
): PayoutMethodValidationResult {
  const errorsById: Record<string, Record<string, string>> = {};

  if (!Array.isArray(methods) || methods.length === 0) {
    return {
      valid: false,
      errorsById,
      formError: "Add at least one payout method.",
    };
  }

  for (const method of methods) {
    const methodErrors: Record<string, string> = {};

    if (method.type === "bank") {
      const bank = method.bank;
      if (!bank?.accountHolderName?.trim()) {
        methodErrors.accountHolderName = "Account holder name is required.";
      }
      if (!bank?.bankName?.trim()) {
        methodErrors.bankName = "Bank name is required.";
      }
      const acctOrIban = (bank?.accountNumber || bank?.iban || "").trim();
      if (!acctOrIban || acctOrIban.length < 4) {
        methodErrors.accountNumber =
          "Enter a valid account number or IBAN (at least 4 characters).";
      }
      const swift = (bank?.swiftBic || "").trim().toUpperCase();
      if (!swift) {
        methodErrors.swiftBic =
          "SWIFT / BIC code is required for international bank transfers.";
      } else if (!SWIFT_BIC_RE.test(swift)) {
        methodErrors.swiftBic =
          "Enter a valid 8 or 11-character SWIFT / BIC code (e.g. BKIGRWRW).";
      }
      if (!(bank?.bankCountry || selectedCountry?.code || "").trim()) {
        methodErrors.bankCountry = "Select the bank country.";
      }
      const intermediary = (bank?.intermediarySwift || "").trim().toUpperCase();
      if (intermediary && !SWIFT_BIC_RE.test(intermediary)) {
        methodErrors.intermediarySwift =
          "Intermediary SWIFT / BIC must be 8 or 11 alphanumeric characters.";
      }
    } else {
      const momo = method.mobileMoney;
      if (!momo?.provider?.trim()) {
        methodErrors.provider = "Mobile money provider is required.";
      }
      if (!momo?.accountName?.trim()) {
        methodErrors.accountName = "Registered recipient name is required.";
      }
      const codeCheck = doesPhoneCodeMatchCountry(
        momo?.phoneCode || "",
        selectedCountry,
      );
      if (!codeCheck.matched && codeCheck.reason) {
        methodErrors.phoneCode = codeCheck.reason;
      }
      const digits = normalizeSubscriberDigits(momo?.phoneNumber || "");
      if (!digits || digits.length < 6) {
        methodErrors.phoneNumber =
          "Enter a valid mobile money phone number (at least 6 digits).";
      }
    }

    if (Object.keys(methodErrors).length > 0) {
      errorsById[method.id] = methodErrors;
    }
  }

  return {
    valid: Object.keys(errorsById).length === 0,
    errorsById,
  };
}

export function toLegacyPayoutFields(
  preferred: PayoutMethod | null,
  countryCode: string,
  payoutCurrency: string,
): {
  payoutPreference: "bank" | "momo";
  bankName: string;
  accountName: string;
  accountNumber: string;
  swiftCode: string;
  routingCode: string;
  iban: string;
  bankCountry: string;
  phoneNumber: string;
  phoneCode: string;
  payoutCurrency: string;
  country: string;
} {
  const normalizedCountry = cleanStr(countryCode, 16).toUpperCase();
  const normalizedCurrency = cleanStr(payoutCurrency, 10).toUpperCase();

  if (!preferred) {
    return {
      payoutPreference: "momo",
      bankName: "",
      accountName: "",
      accountNumber: "",
      swiftCode: "",
      routingCode: "",
      iban: "",
      bankCountry: normalizedCountry,
      phoneNumber: "",
      phoneCode: "",
      payoutCurrency: normalizedCurrency,
      country: normalizedCountry,
    };
  }

  if (preferred.type === "bank" && preferred.bank) {
    const accountNumber =
      preferred.bank.accountNumber.trim() || preferred.bank.iban?.trim() || "";
    return {
      payoutPreference: "bank",
      bankName: preferred.bank.bankName.trim(),
      accountName: preferred.bank.accountHolderName.trim(),
      accountNumber,
      swiftCode: preferred.bank.swiftBic.trim().toUpperCase(),
      routingCode: (preferred.bank.routingCode || "").trim(),
      iban: (preferred.bank.iban || "").trim().toUpperCase(),
      bankCountry:
        (preferred.bank.bankCountry || normalizedCountry).trim().toUpperCase(),
      phoneNumber: "",
      phoneCode: "",
      payoutCurrency: normalizedCurrency,
      country: normalizedCountry,
    };
  }

  const momo = preferred.mobileMoney;
  const fullPhone =
    momo?.fullPhoneNumber?.trim() ||
    buildFullPhoneNumber(momo?.phoneCode || "", momo?.phoneNumber || "") ||
    momo?.phoneNumber?.trim() ||
    "";

  return {
    payoutPreference: "momo",
    bankName: momo?.provider?.trim() || "Mobile Money",
    accountName: momo?.accountName?.trim() || "",
    accountNumber: fullPhone,
    swiftCode: "",
    routingCode: "",
    iban: "",
    bankCountry: normalizedCountry,
    phoneNumber: fullPhone,
    phoneCode: normalizeDialCode(momo?.phoneCode || ""),
    payoutCurrency: normalizedCurrency,
    country: normalizedCountry,
  };
}

export function buildSeedPayoutMethodsFromLegacy(
  source: {
    payoutPreference?: unknown;
    bankName?: unknown;
    accountName?: unknown;
    accountNumber?: unknown;
    swiftCode?: unknown;
    country?: unknown;
    phoneNumber?: unknown;
    network?: unknown;
    payoutNumber?: unknown;
    verifiedPayoutPreference?: unknown;
    verifiedBankName?: unknown;
    verifiedAccountName?: unknown;
    verifiedAccountNumber?: unknown;
    verifiedSwiftCode?: unknown;
  },
  countries: CountryOptionRecord[],
): PayoutMethod[] {
  const pref = cleanStr(
    source.verifiedPayoutPreference ?? source.payoutPreference,
    40,
  ).toLowerCase();
  const bankName = cleanStr(source.verifiedBankName ?? source.bankName ?? source.network, 160);
  const accountName = cleanStr(source.verifiedAccountName ?? source.accountName, 160);
  const accountNumber = cleanStr(
    source.verifiedAccountNumber ?? source.accountNumber ?? source.payoutNumber ?? source.phoneNumber,
    80,
  );
  const swift = cleanStr(source.verifiedSwiftCode ?? source.swiftCode, 20);
  const matchedCountry = resolveCountryFromDbList(
    cleanStr(source.country, 120),
    countries,
  );
  const defaultDialCode = normalizeDialCode(matchedCountry?.phoneCode || "");

  if (!bankName && !accountName && !accountNumber) {
    return [];
  }

  if (pref === "bank") {
    return [
      {
        id: "pm_legacy_1",
        type: "bank",
        isPreferred: true,
        bank: {
          accountHolderName: accountName,
          bankName,
          accountNumber,
          swiftBic: swift === "N/A" ? "" : swift.toUpperCase(),
          bankCountry: matchedCountry?.code || cleanStr(source.country, 16).toUpperCase(),
        },
      },
    ];
  }

  let phoneCode = defaultDialCode;
  let localNumber = accountNumber;
  if (accountNumber.startsWith("+") && defaultDialCode && accountNumber.startsWith(defaultDialCode)) {
    phoneCode = defaultDialCode;
    localNumber = accountNumber.slice(defaultDialCode.length).trim();
  }

  return [
    {
      id: "pm_legacy_1",
      type: "mobile_money",
      isPreferred: true,
      mobileMoney: {
        provider: bankName || "MTN Mobile Money",
        accountName,
        phoneCode,
        phoneNumber: localNumber,
        fullPhoneNumber:
          buildFullPhoneNumber(phoneCode, localNumber) || accountNumber,
      },
    },
  ];
}
