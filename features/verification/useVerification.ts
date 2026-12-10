"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collection, getDocs, orderBy, query } from "firebase/firestore";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { auth, db } from "@/db/firebase";
import { sendCommsEmail } from "@/lib/commsService";
import { getClientAdminEmail } from "@/lib/comms/adminEmail";
import { subscribeToLatestVerificationRequest } from "@/lib/payoutsService";
import {
  buildFullPhoneNumber,
  buildSeedPayoutMethodsFromLegacy,
  createEmptyPayoutMethod,
  getPreferredPayoutMethod,
  normalizeDialCode,
  normalizePayoutMethods,
  resolveCountryFromDbList,
  toLegacyPayoutFields,
  validatePayoutMethods,
  type BankPayoutDetails,
  type CountryOptionRecord,
  type MobileMoneyPayoutDetails,
  type PayoutMethod,
  type PayoutMethodType,
} from "@/lib/payouts/methods";
import {
  storedAssetValue,
  uploadFile,
  type UploadResult,
} from "@/lib/uploadService";
import {
  hasPendingVerificationRequest,
  submitVerificationRequest,
} from "@/lib/verificationService";
import type {
  VerificationCountryCurrencyMapping,
  VerificationCurrencyOption,
  VerificationFlowProps,
  VerificationLegacySummary,
  VerificationValidationErrors,
  VerificationValues,
} from "./types";

async function uploadVerificationDocument(
  file: File,
  handle: string,
): Promise<UploadResult> {
  try {
    return await uploadFile(file, "verification_document", handle, undefined, "private");
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (message.includes("not configured")) {
      return await uploadFile(file, "verification_document", handle, undefined, "public");
    }
    throw error;
  }
}

export function useVerification(): VerificationFlowProps {
  const { creator, user } = useAuth();

  const [editingOverride, setEditingOverride] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [referenceLoading, setReferenceLoading] = useState(true);
  const [countries, setCountries] = useState<CountryOptionRecord[]>([]);
  const [currencies, setCurrencies] = useState<VerificationCurrencyOption[]>([]);
  const [countryCurrencies, setCountryCurrencies] = useState<
    VerificationCountryCurrencyMapping[]
  >([]);
  const [values, setValues] = useState<VerificationValues>(() => ({
    country: "",
    payoutCurrency: "",
    payoutMethods: [createEmptyPayoutMethod("mobile_money", { id: "pm_initial_1", isPreferred: true })],
  }));
  const [latestRequest, setLatestRequest] = useState<Record<string, unknown> | null>(null);
  const [idFile, setIdFile] = useState<File | null>(null);
  const [validationErrors, setValidationErrors] =
    useState<VerificationValidationErrors>({});
  const userEditedRef = useRef(false);

  const uid = creator?.uid || user?.uid || "";
  const creatorRecord = creator as unknown as Record<string, unknown> | null;

  useEffect(() => {
    let active = true;
    const loadReferences = async () => {
      setReferenceLoading(true);
      try {
        const [countriesSnap, currenciesSnap, mappingsSnap] = await Promise.all([
          getDocs(query(collection(db, "countries"), orderBy("name", "asc"))),
          getDocs(query(collection(db, "currencies"), orderBy("code", "asc"))),
          getDocs(query(collection(db, "countryCurrencies"))),
        ]);
        if (!active) return;
        setCountries(
          countriesSnap.docs.map((entry) => ({
            id: entry.id,
            ...(entry.data() as Omit<CountryOptionRecord, "id">),
          })),
        );
        setCurrencies(
          currenciesSnap.docs.map((entry) => ({
            id: entry.id,
            ...(entry.data() as Omit<VerificationCurrencyOption, "id">),
          })),
        );
        setCountryCurrencies(
          mappingsSnap.docs.map(
            (entry) => entry.data() as VerificationCountryCurrencyMapping,
          ),
        );
      } catch (error) {
        console.error("Failed to load verification countries/currencies:", error);
      } finally {
        if (active) setReferenceLoading(false);
      }
    };
    void loadReferences();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!uid) return;
    const unsub = subscribeToLatestVerificationRequest(uid, (docData) => {
      setLatestRequest(docData);
    });
    return () => unsub();
  }, [uid]);

  // Hydrate initial values from creator / latest verification request before user starts editing
  useEffect(() => {
    if (userEditedRef.current || referenceLoading) return;

    const rawCountry =
      (typeof creatorRecord?.verifiedCountry === "string" && creatorRecord.verifiedCountry) ||
      (typeof latestRequest?.country === "string" && latestRequest.country) ||
      (typeof creatorRecord?.country === "string" && creatorRecord.country) ||
      "";
    const matchedCountry = resolveCountryFromDbList(rawCountry, countries);
    const resolvedCountryCode = matchedCountry?.code?.toUpperCase() || rawCountry.trim();
    const defaultPhoneCode = normalizeDialCode(matchedCountry?.phoneCode || "");

    const rawPayoutCurrency =
      (typeof creatorRecord?.verifiedPayoutCurrency === "string" &&
        creatorRecord.verifiedPayoutCurrency) ||
      (typeof creatorRecord?.payoutCurrency === "string" && creatorRecord.payoutCurrency) ||
      (typeof latestRequest?.payoutCurrency === "string" && latestRequest.payoutCurrency) ||
      (typeof creatorRecord?.currency === "string" && creatorRecord.currency) ||
      "";

    const creatorMethods = normalizePayoutMethods(
      creatorRecord?.payoutMethods,
      creatorRecord?.preferredPayoutMethodId,
    );
    const requestMethods = normalizePayoutMethods(
      latestRequest?.payoutMethods,
      latestRequest?.preferredPayoutMethodId,
    );

    let seededMethods: PayoutMethod[] =
      creatorMethods.length > 0
        ? creatorMethods
        : requestMethods.length > 0
          ? requestMethods
          : buildSeedPayoutMethodsFromLegacy(
              {
                ...(latestRequest || {}),
                ...(creatorRecord || {}),
                country: resolvedCountryCode,
              },
              countries,
            );

    if (seededMethods.length === 0) {
      seededMethods = [
        createEmptyPayoutMethod("mobile_money", {
          id: "pm_initial_1",
          isPreferred: true,
          countryCode: resolvedCountryCode,
          phoneCode: defaultPhoneCode,
        }),
      ];
    }

    setValues({
      country: resolvedCountryCode,
      payoutCurrency: rawPayoutCurrency.trim().toUpperCase(),
      payoutMethods: seededMethods,
    });
  }, [creatorRecord, latestRequest, countries, referenceLoading]);

  const status =
    creator?.verified === true
      ? "approved"
      : (creator?.verificationStatus ?? null);
  const isAlreadyVerified = status === "approved";
  const isEditing =
    editingOverride ?? (!status || status === "rejected" || status === "revoked");

  const legacySummary: VerificationLegacySummary | null = useMemo(() => {
    const accountNumber = String(
      creatorRecord?.verifiedAccountNumber ||
        latestRequest?.accountNumber ||
        creatorRecord?.payoutNumber ||
        "",
    ).trim();
    const bankName = String(
      creatorRecord?.verifiedBankName ||
        latestRequest?.bankName ||
        creatorRecord?.network ||
        "",
    ).trim();
    const accountName = String(
      creatorRecord?.verifiedAccountName || latestRequest?.accountName || "",
    ).trim();
    const payoutPreference = String(
      creatorRecord?.verifiedPayoutPreference ||
        latestRequest?.payoutPreference ||
        creatorRecord?.payoutPreference ||
        "momo",
    ).trim();
    const swiftCode = String(
      creatorRecord?.verifiedSwiftCode || latestRequest?.swiftCode || "",
    ).trim();
    const country = String(
      creatorRecord?.verifiedCountry ||
        latestRequest?.country ||
        creatorRecord?.country ||
        "",
    ).trim();
    const payoutCurrency = String(
      creatorRecord?.verifiedPayoutCurrency ||
        creatorRecord?.payoutCurrency ||
        latestRequest?.payoutCurrency ||
        "",
    ).trim();

    if (!accountNumber && !bankName && !accountName) return null;
    return {
      payoutPreference,
      bankName,
      accountName,
      accountNumber,
      swiftCode,
      country,
      payoutCurrency,
    };
  }, [creatorRecord, latestRequest]);

  const creatorRevokedReason =
    typeof creatorRecord?.verificationRevokedReason === "string"
      ? creatorRecord.verificationRevokedReason
      : "";
  const creatorRejectionReason =
    typeof creatorRecord?.verificationRejectionReason === "string"
      ? creatorRecord.verificationRejectionReason
      : "";
  const requestRejectionReason =
    typeof latestRequest?.rejectionReason === "string"
      ? latestRequest.rejectionReason
      : typeof latestRequest?.revocationReason === "string"
        ? latestRequest.revocationReason
        : "";
  const rejectionReason =
    (status === "revoked" ? creatorRevokedReason : "") ||
    creatorRejectionReason ||
    creatorRevokedReason ||
    requestRejectionReason ||
    null;

  const onCountryChange = useCallback(
    (countryCode: string) => {
      userEditedRef.current = true;
      const upperCode = countryCode.trim().toUpperCase();
      const countryObj = resolveCountryFromDbList(upperCode, countries);
      const nextPhoneCode = normalizeDialCode(countryObj?.phoneCode || "");

      const mappings = countryCurrencies.filter(
        (m) => String(m.countryCode || "").trim().toUpperCase() === upperCode,
      );
      const defaultMapping = mappings.find((m) => m.isDefault) ?? mappings[0];
      const suggestedCurrency = defaultMapping
        ? String(defaultMapping.currencyCode || "").trim().toUpperCase()
        : "";

      setValues((prev) => ({
        ...prev,
        country: upperCode,
        payoutCurrency: prev.payoutCurrency || suggestedCurrency,
        payoutMethods: prev.payoutMethods.map((m) => {
          if (m.type === "bank" && m.bank && !m.bank.bankCountry) {
            return { ...m, bank: { ...m.bank, bankCountry: upperCode } };
          }
          if (
            m.type === "mobile_money" &&
            m.mobileMoney &&
            !m.mobileMoney.phoneCode &&
            nextPhoneCode
          ) {
            return {
              ...m,
              mobileMoney: {
                ...m.mobileMoney,
                phoneCode: nextPhoneCode,
                fullPhoneNumber: buildFullPhoneNumber(
                  nextPhoneCode,
                  m.mobileMoney.phoneNumber,
                ),
              },
            };
          }
          return m;
        }),
      }));
      setValidationErrors((prev) => ({ ...prev, country: undefined }));
    },
    [countries, countryCurrencies],
  );

  const onPayoutCurrencyChange = useCallback((currencyCode: string) => {
    userEditedRef.current = true;
    setValues((prev) => ({
      ...prev,
      payoutCurrency: currencyCode.trim().toUpperCase(),
    }));
    setValidationErrors((prev) => ({ ...prev, payoutCurrency: undefined }));
  }, []);

  const onAddMethod = useCallback(
    (type: PayoutMethodType = "bank") => {
      userEditedRef.current = true;
      const selectedCountry = resolveCountryFromDbList(values.country, countries);
      const nextMethod = createEmptyPayoutMethod(type, {
        isPreferred: values.payoutMethods.length === 0,
        countryCode: selectedCountry?.code || values.country,
        phoneCode: selectedCountry?.phoneCode || "",
      });
      setValues((prev) => ({
        ...prev,
        payoutMethods: [...prev.payoutMethods, nextMethod],
      }));
      setValidationErrors((prev) => ({ ...prev, form: undefined }));
    },
    [values.country, values.payoutMethods.length, countries],
  );

  const onRemoveMethod = useCallback((id: string) => {
    userEditedRef.current = true;
    setValues((prev) => {
      const remaining = prev.payoutMethods.filter((m) => m.id !== id);
      if (remaining.length === 0) return prev;
      const hasPreferred = remaining.some((m) => m.isPreferred);
      const normalized = hasPreferred
        ? remaining
        : remaining.map((m, idx) => ({ ...m, isPreferred: idx === 0 }));
      return { ...prev, payoutMethods: normalized };
    });
  }, []);

  const onSelectPreferred = useCallback((id: string) => {
    userEditedRef.current = true;
    setValues((prev) => ({
      ...prev,
      payoutMethods: prev.payoutMethods.map((m) => ({
        ...m,
        isPreferred: m.id === id,
      })),
    }));
  }, []);

  const onMethodTypeChange = useCallback(
    (id: string, type: PayoutMethodType) => {
      userEditedRef.current = true;
      const selectedCountry = resolveCountryFromDbList(values.country, countries);
      setValues((prev) => ({
        ...prev,
        payoutMethods: prev.payoutMethods.map((m) => {
          if (m.id !== id || m.type === type) return m;
          return createEmptyPayoutMethod(type, {
            id: m.id,
            isPreferred: m.isPreferred,
            countryCode: selectedCountry?.code || prev.country,
            phoneCode: selectedCountry?.phoneCode || "",
          });
        }),
      }));
      setValidationErrors((prev) => {
        if (!prev.methods?.[id]) return prev;
        const nextMethods = { ...prev.methods };
        delete nextMethods[id];
        return { ...prev, methods: nextMethods };
      });
    },
    [values.country, countries],
  );

  const onBankFieldChange = useCallback(
    (id: string, field: keyof BankPayoutDetails, value: string) => {
      userEditedRef.current = true;
      setValues((prev) => ({
        ...prev,
        payoutMethods: prev.payoutMethods.map((m) => {
          if (m.id !== id) return m;
          return {
            ...m,
            bank: {
              ...(m.bank || {
                accountHolderName: "",
                bankName: "",
                accountNumber: "",
                swiftBic: "",
                bankCountry: prev.country,
              }),
              [field]: value,
            },
          };
        }),
      }));
      setValidationErrors((prev) => {
        if (!prev.methods?.[id]?.[field]) return prev;
        const nextMethodErrors = { ...prev.methods[id] };
        delete nextMethodErrors[field];
        return {
          ...prev,
          methods: { ...prev.methods, [id]: nextMethodErrors },
        };
      });
    },
    [],
  );

  const onMobileMoneyFieldChange = useCallback(
    (id: string, field: keyof MobileMoneyPayoutDetails, value: string) => {
      userEditedRef.current = true;
      setValues((prev) => ({
        ...prev,
        payoutMethods: prev.payoutMethods.map((m) => {
          if (m.id !== id) return m;
          const currentMomo = m.mobileMoney || {
            provider: "",
            accountName: "",
            phoneCode: "",
            phoneNumber: "",
            fullPhoneNumber: "",
          };
          const updated = { ...currentMomo, [field]: value };
          updated.fullPhoneNumber = buildFullPhoneNumber(
            updated.phoneCode,
            updated.phoneNumber,
          );
          return { ...m, mobileMoney: updated };
        }),
      }));
      setValidationErrors((prev) => {
        if (!prev.methods?.[id]?.[field]) return prev;
        const nextMethodErrors = { ...prev.methods[id] };
        delete nextMethodErrors[field];
        return {
          ...prev,
          methods: { ...prev.methods, [id]: nextMethodErrors },
        };
      });
    },
    [],
  );

  const onFileChange = useCallback((file: File | null) => {
    setIdFile(file);
    setValidationErrors((prev) => ({ ...prev, idFile: undefined }));
  }, []);

  const onSubmit = async () => {
    const errors: VerificationValidationErrors = {};
    const selectedCountry = resolveCountryFromDbList(values.country, countries);

    if (!values.country.trim() || (countries.length > 0 && !selectedCountry)) {
      errors.country = "Select your country from the list.";
    }
    if (!values.payoutCurrency.trim()) {
      errors.payoutCurrency = "Select the currency you want to receive payouts in.";
    }

    const normalizedMethods = normalizePayoutMethods(values.payoutMethods);
    const methodsCheck = validatePayoutMethods(
      normalizedMethods,
      selectedCountry ??
        (values.country ? { code: values.country, name: values.country } : null),
    );
    if (!methodsCheck.valid) {
      errors.form = methodsCheck.formError;
      errors.methods = methodsCheck.errorsById;
    }

    if (!isAlreadyVerified && !idFile) {
      errors.idFile = "Please upload an identity document.";
    }

    const hasErrors = Boolean(
      errors.country ||
        errors.payoutCurrency ||
        errors.form ||
        errors.idFile ||
        (errors.methods && Object.keys(errors.methods).length > 0),
    );

    if (hasErrors) {
      setValidationErrors(errors);
      const firstMethodErr = errors.methods
        ? Object.values(errors.methods)
            .flatMap((m) => Object.values(m))
            .find(Boolean)
        : undefined;
      toast.error(
        errors.country ||
          errors.payoutCurrency ||
          errors.form ||
          firstMethodErr ||
          errors.idFile ||
          "Please fix the highlighted payout details.",
      );
      return;
    }

    setValidationErrors({});
    setLoading(true);

    try {
      if (!creator?.handle || !uid) {
        toast.error("Creator profile is not ready");
        return;
      }

      const preferredMethod = getPreferredPayoutMethod(normalizedMethods);
      const countryCode = selectedCountry?.code?.toUpperCase() || values.country.trim().toUpperCase();
      const payoutCurrency = values.payoutCurrency.trim().toUpperCase();

      if (isAlreadyVerified) {
        const currentUser = auth.currentUser;
        if (!currentUser) {
          toast.error("Please sign in again to update payout services.");
          return;
        }
        const token = await currentUser.getIdToken();
        const res = await fetch("/api/creators/payout-methods", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            country: countryCode,
            payoutCurrency,
            payoutMethods: normalizedMethods,
            preferredPayoutMethodId: preferredMethod?.id || "",
          }),
        });
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        if (!res.ok) {
          toast.error(payload?.error || "Failed to update payout services");
          return;
        }

        window.dispatchEvent(new Event("agaseke:refresh-auth"));
        userEditedRef.current = false;
        setEditingOverride(false);
        toast.success("Payout services updated!");
        return;
      }

      if (await hasPendingVerificationRequest(uid)) {
        toast.error("You already have a pending verification request");
        return;
      }

      const uploadResult = await uploadVerificationDocument(idFile!, creator.handle);
      const idDocumentValue = storedAssetValue(uploadResult);
      const creatorEmail =
        typeof creatorRecord?.email === "string" && creatorRecord.email.trim()
          ? creatorRecord.email.trim()
          : user?.email || "";
      const legacy = toLegacyPayoutFields(
        preferredMethod,
        countryCode,
        payoutCurrency,
      );

      const payload: Record<string, unknown> = {
        schemaVersion: 3,
        uid,
        creatorHandle: creator.handle,
        handle: creator.handle,
        creatorName: creator.name || creator.handle,
        email: creatorEmail,
        country: countryCode,
        payoutCurrency,
        payoutMethods: normalizedMethods,
        preferredPayoutMethodId: preferredMethod?.id || "",
        phoneNumber: legacy.phoneNumber || creator.payoutNumber || "",
        phoneCode: legacy.phoneCode,
        phoneVerified: Boolean(creator.phoneVerified),
        bankName: legacy.bankName,
        accountName: legacy.accountName,
        accountNumber: legacy.accountNumber,
        swiftCode: legacy.swiftCode || "N/A",
        routingCode: legacy.routingCode,
        iban: legacy.iban,
        bankCountry: legacy.bankCountry,
        payoutPreference: legacy.payoutPreference,
        status: "pending",
        idDocumentUrl: idDocumentValue,
        idDocumentKey: uploadResult.key,
        idDocumentVisibility: uploadResult.visibility,
        idDocumentName: idFile!.name,
        idDocumentMimeType: idFile!.type || "",
      };

      await submitVerificationRequest(payload, String(creator.handle));

      try {
        await sendCommsEmail("verification_request", {
          adminEmail: getClientAdminEmail(),
          uid,
          creatorHandle: creator.handle,
          creatorName: creator.name || creator.handle,
          email: creatorEmail,
          phoneNumber: legacy.phoneNumber || creator.payoutNumber || "",
          accountName: legacy.accountName,
          bankName: legacy.bankName,
          accountNumber: legacy.accountNumber,
          country: countryCode,
          payoutCurrency,
          payoutPreference: legacy.payoutPreference,
          swiftCode: legacy.swiftCode || "N/A",
          payoutMethodsCount: normalizedMethods.length,
        });
      } catch (emailErr) {
        console.warn("Verification submitted but admin email failed:", emailErr);
      }

      toast.success("Submission Successful");
      userEditedRef.current = false;
      setEditingOverride(false);
    } catch {
      toast.error("Error submitting");
    } finally {
      setLoading(false);
    }
  };

  return {
    status,
    isEditing,
    isAlreadyVerified,
    onStartEditing: () => setEditingOverride(true),
    onCancelEditing: () => {
      userEditedRef.current = false;
      setValidationErrors({});
      setEditingOverride(false);
    },
    values,
    countries,
    currencies,
    countryCurrencies,
    referenceLoading,
    legacySummary,
    validationErrors,
    onCountryChange,
    onPayoutCurrencyChange,
    onAddMethod,
    onRemoveMethod,
    onSelectPreferred,
    onMethodTypeChange,
    onBankFieldChange,
    onMobileMoneyFieldChange,
    idFile,
    onFileChange,
    loading,
    onSubmit,
    rejectionReason,
  };
}
