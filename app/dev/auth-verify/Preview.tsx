"use client";

import { useState } from "react";
import { AuthShell } from "@/components/shell/AuthShell";
import { VerificationFlow } from "@/features/verification/VerificationFlow";
import {
  buildFullPhoneNumber,
  createEmptyPayoutMethod,
  type BankPayoutDetails,
  type CountryOptionRecord,
  type MobileMoneyPayoutDetails,
  type PayoutMethodType,
} from "@/lib/payouts/methods";
import type {
  VerificationCountryCurrencyMapping,
  VerificationCurrencyOption,
  VerificationStatus,
  VerificationValues,
} from "@/features/verification/types";

const SAMPLE_COUNTRIES: CountryOptionRecord[] = [
  { id: "rw", code: "RW", name: "Rwanda", flag: "🇷🇼", phoneCode: "+250" },
  { id: "ke", code: "KE", name: "Kenya", flag: "🇰🇪", phoneCode: "+254" },
  { id: "us", code: "US", name: "United States", flag: "🇺🇸", phoneCode: "+1" },
];

const SAMPLE_CURRENCIES: VerificationCurrencyOption[] = [
  { id: "rwf", code: "RWF", name: "Rwandan Franc", symbol: "FRw", enabled: true },
  { id: "usd", code: "USD", name: "US Dollar", symbol: "$", enabled: true },
  { id: "kes", code: "KES", name: "Kenyan Shilling", symbol: "KSh", enabled: true },
];

const SAMPLE_MAPPINGS: VerificationCountryCurrencyMapping[] = [
  { countryCode: "RW", currencyCode: "RWF", isDefault: true },
  { countryCode: "KE", currencyCode: "KES", isDefault: true },
  { countryCode: "US", currencyCode: "USD", isDefault: true },
];

const INITIAL_VALUES: VerificationValues = {
  country: "RW",
  payoutCurrency: "RWF",
  payoutMethods: [
    {
      id: "pm_preview_1",
      type: "mobile_money",
      isPreferred: true,
      mobileMoney: {
        provider: "MTN Mobile Money",
        accountName: "Aline Uwase",
        phoneCode: "+250",
        phoneNumber: "780000000",
        fullPhoneNumber: "+250780000000",
      },
    },
  ],
};

export function AuthVerifyPreview() {
  const [status] = useState<VerificationStatus>(null);
  const [isEditing, setIsEditing] = useState(true);
  const [values, setValues] = useState<VerificationValues>(INITIAL_VALUES);
  const [idFile, setIdFile] = useState<File | null>(null);

  return (
    <AuthShell>
      <VerificationFlow
        status={status}
        isEditing={isEditing}
        isAlreadyVerified={false}
        onStartEditing={() => setIsEditing(true)}
        onCancelEditing={() => setIsEditing(false)}
        values={values}
        countries={SAMPLE_COUNTRIES}
        currencies={SAMPLE_CURRENCIES}
        countryCurrencies={SAMPLE_MAPPINGS}
        onCountryChange={(country) =>
          setValues((prev) => ({ ...prev, country }))
        }
        onPayoutCurrencyChange={(payoutCurrency) =>
          setValues((prev) => ({ ...prev, payoutCurrency }))
        }
        onAddMethod={(type: PayoutMethodType = "bank") => {
          const selected = SAMPLE_COUNTRIES.find((c) => c.code === values.country);
          setValues((prev) => ({
            ...prev,
            payoutMethods: [
              ...prev.payoutMethods,
              createEmptyPayoutMethod(type, {
                countryCode: prev.country,
                phoneCode: selected?.phoneCode || "",
              }),
            ],
          }));
        }}
        onRemoveMethod={(id) =>
          setValues((prev) => {
            const remaining = prev.payoutMethods.filter((m) => m.id !== id);
            if (remaining.length === 0) return prev;
            const hasPreferred = remaining.some((m) => m.isPreferred);
            return {
              ...prev,
              payoutMethods: hasPreferred
                ? remaining
                : remaining.map((m, idx) => ({ ...m, isPreferred: idx === 0 })),
            };
          })
        }
        onSelectPreferred={(id) =>
          setValues((prev) => ({
            ...prev,
            payoutMethods: prev.payoutMethods.map((m) => ({
              ...m,
              isPreferred: m.id === id,
            })),
          }))
        }
        onMethodTypeChange={(id, type) => {
          const selected = SAMPLE_COUNTRIES.find((c) => c.code === values.country);
          setValues((prev) => ({
            ...prev,
            payoutMethods: prev.payoutMethods.map((m) =>
              m.id === id
                ? createEmptyPayoutMethod(type, {
                    id: m.id,
                    isPreferred: m.isPreferred,
                    countryCode: prev.country,
                    phoneCode: selected?.phoneCode || "",
                  })
                : m,
            ),
          }));
        }}
        onBankFieldChange={(id, field: keyof BankPayoutDetails, value) =>
          setValues((prev) => ({
            ...prev,
            payoutMethods: prev.payoutMethods.map((m) =>
              m.id === id
                ? {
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
                  }
                : m,
            ),
          }))
        }
        onMobileMoneyFieldChange={(
          id,
          field: keyof MobileMoneyPayoutDetails,
          value,
        ) =>
          setValues((prev) => ({
            ...prev,
            payoutMethods: prev.payoutMethods.map((m) => {
              if (m.id !== id) return m;
              const next = {
                ...(m.mobileMoney || {
                  provider: "",
                  accountName: "",
                  phoneCode: "",
                  phoneNumber: "",
                  fullPhoneNumber: "",
                }),
                [field]: value,
              };
              next.fullPhoneNumber = buildFullPhoneNumber(
                next.phoneCode,
                next.phoneNumber,
              );
              return { ...m, mobileMoney: next };
            }),
          }))
        }
        idFile={idFile}
        onFileChange={setIdFile}
        loading={false}
        onSubmit={() => undefined}
      />
    </AuthShell>
  );
}
