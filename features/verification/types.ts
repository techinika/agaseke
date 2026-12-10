import type {
  BankPayoutDetails,
  CountryOptionRecord,
  MobileMoneyPayoutDetails,
  PayoutMethod,
  PayoutMethodType,
} from "@/lib/payouts/methods";

export type VerificationStatus = "approved" | "pending" | "rejected" | "revoked" | null;

export interface VerificationCurrencyOption {
  id?: string;
  code: string;
  name: string;
  symbol?: string;
  enabled?: boolean;
}

export interface VerificationCountryCurrencyMapping {
  countryCode: string;
  currencyCode: string;
  isDefault?: boolean;
}

export interface VerificationLegacySummary {
  payoutPreference: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  swiftCode?: string;
  country?: string;
  payoutCurrency?: string;
}

export interface VerificationValidationErrors {
  country?: string;
  payoutCurrency?: string;
  idFile?: string;
  form?: string;
  methods?: Record<string, Record<string, string>>;
}

export interface VerificationValues {
  country: string;
  payoutCurrency: string;
  payoutMethods: PayoutMethod[];
}

export interface VerificationFlowProps {
  status: VerificationStatus;
  isEditing: boolean;
  isAlreadyVerified: boolean;
  onStartEditing: () => void;
  onCancelEditing?: () => void;
  values: VerificationValues;
  countries: CountryOptionRecord[];
  currencies: VerificationCurrencyOption[];
  countryCurrencies: VerificationCountryCurrencyMapping[];
  referenceLoading?: boolean;
  legacySummary?: VerificationLegacySummary | null;
  validationErrors?: VerificationValidationErrors;
  onCountryChange: (countryCode: string) => void;
  onPayoutCurrencyChange: (currencyCode: string) => void;
  onAddMethod: (type?: PayoutMethodType) => void;
  onRemoveMethod: (id: string) => void;
  onSelectPreferred: (id: string) => void;
  onMethodTypeChange: (id: string, type: PayoutMethodType) => void;
  onBankFieldChange: (id: string, field: keyof BankPayoutDetails, value: string) => void;
  onMobileMoneyFieldChange: (
    id: string,
    field: keyof MobileMoneyPayoutDetails,
    value: string,
  ) => void;
  idFile: File | null;
  onFileChange: (file: File | null) => void;
  loading: boolean;
  onSubmit: () => void;
  rejectionReason?: string | null;
}
