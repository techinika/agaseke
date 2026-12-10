import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { OnboardingFlow } from "@/features/onboarding/OnboardingFlow";
import { VerificationFlow } from "@/features/verification/VerificationFlow";
import type { OnboardingFlowProps } from "@/features/onboarding/types";
import type { VerificationFlowProps } from "@/features/verification/types";

const onboardingProps: OnboardingFlowProps = {
  step: 1,
  formData: {
    username: "aline",
    fullName: "Aline Uwase",
    bio: "Stories and music.",
    momoNumber: "+250 780 000 000",
    momoNetwork: "MTN",
    country: "RW",
    currency: "RWF",
    socials: {
      instagram: "",
      linkedin: "",
      twitter: "",
      youtube: "",
      tiktok: "",
      web: "",
    },
  },
  usernameStatus: "available",
  countries: [{ id: "rw", code: "RW", name: "Rwanda", flag: "🇷🇼" }],
  currencies: [{ code: "RWF", name: "Rwandan Franc", symbol: "FRw" }],
  availableCurrencies: [{ code: "RWF", name: "Rwandan Franc", symbol: "FRw" }],
  locationDataError: false,
  locationLoading: false,
  loading: false,
  onFieldChange: vi.fn(),
  onSocialChange: vi.fn(),
  onNext: vi.fn(),
  onBack: vi.fn(),
  onFinish: vi.fn(),
  onSkip: vi.fn(),
  onRetryLocation: vi.fn(),
};

const sampleCountries = [
  { id: "rw", code: "RW", name: "Rwanda", flag: "🇷🇼", phoneCode: "+250" },
  { id: "ke", code: "KE", name: "Kenya", flag: "🇰🇪", phoneCode: "+254" },
];

const sampleCurrencies = [
  { id: "rwf", code: "RWF", name: "Rwandan Franc", symbol: "FRw", enabled: true },
  { id: "usd", code: "USD", name: "US Dollar", symbol: "$", enabled: true },
];

const verificationProps: VerificationFlowProps = {
  status: null,
  isEditing: true,
  isAlreadyVerified: false,
  onStartEditing: vi.fn(),
  onCancelEditing: vi.fn(),
  values: {
    country: "RW",
    payoutCurrency: "RWF",
    payoutMethods: [
      {
        id: "pm_1",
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
  },
  countries: sampleCountries,
  currencies: sampleCurrencies,
  countryCurrencies: [{ countryCode: "RW", currencyCode: "RWF", isDefault: true }],
  onCountryChange: vi.fn(),
  onPayoutCurrencyChange: vi.fn(),
  onAddMethod: vi.fn(),
  onRemoveMethod: vi.fn(),
  onSelectPreferred: vi.fn(),
  onMethodTypeChange: vi.fn(),
  onBankFieldChange: vi.fn(),
  onMobileMoneyFieldChange: vi.fn(),
  idFile: null,
  onFileChange: vi.fn(),
  loading: false,
  onSubmit: vi.fn(),
};

describe("onboarding flow", () => {
  it("labels the username field and reports progress", () => {
    render(<OnboardingFlow {...onboardingProps} />);

    expect(
      screen.getByRole("textbox", { name: /your agaseke address/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
    expect(screen.getByRole("button", { name: /continue/i })).toBeEnabled();
  });

  it("blocks continue and explains a taken username", () => {
    render(<OnboardingFlow {...onboardingProps} usernameStatus="taken" />);

    expect(screen.getByRole("alert")).toHaveTextContent(/already taken/i);
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();
  });

  it("shows a retry state when location settings fail", () => {
    render(<OnboardingFlow {...onboardingProps} step={2} locationDataError />);

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(onboardingProps.onRetryLocation).toHaveBeenCalledTimes(1);
  });

  it("renders the review summary and launch action", () => {
    render(<OnboardingFlow {...onboardingProps} step={6} />);

    expect(screen.getByText("agaseke.me/aline")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /launch my agaseke/i }));
    expect(onboardingProps.onFinish).toHaveBeenCalledTimes(1);
  });
});

describe("verification flow", () => {
  it("renders DB country combobox, payout currency, payout methods, and document upload without phone OTP", () => {
    render(<VerificationFlow {...verificationProps} />);

    expect(screen.getByRole("combobox", { name: /country/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/preferred payout currency/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/registered account name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/identity document/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/verification code/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /send.*code/i }),
    ).not.toBeInTheDocument();
  });

  it("lets creators add payout methods and mark one as preferred", () => {
    const onAddMethod = vi.fn();
    const onSelectPreferred = vi.fn();

    render(
      <VerificationFlow
        {...verificationProps}
        onAddMethod={onAddMethod}
        onSelectPreferred={onSelectPreferred}
        values={{
          ...verificationProps.values,
          payoutMethods: [
            ...verificationProps.values.payoutMethods,
            {
              id: "pm_2",
              type: "bank",
              isPreferred: false,
              bank: {
                accountHolderName: "Aline Uwase",
                bankName: "Bank of Kigali",
                accountNumber: "400123456789",
                swiftBic: "BKIGRWRW",
                bankCountry: "RW",
              },
            },
          ],
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /add bank/i }));
    expect(onAddMethod).toHaveBeenCalledWith("bank");

    fireEvent.click(screen.getByRole("button", { name: /set as preferred/i }));
    expect(onSelectPreferred).toHaveBeenCalledWith("pm_2");
    expect(screen.getByLabelText(/swift \/ bic/i)).toBeInTheDocument();
  });

  it("warns inline when mobile money phone code does not match selected country", () => {
    render(
      <VerificationFlow
        {...verificationProps}
        values={{
          ...verificationProps.values,
          country: "RW",
          payoutMethods: [
            {
              id: "pm_mismatch",
              type: "mobile_money",
              isPreferred: true,
              mobileMoney: {
                provider: "M-Pesa",
                accountName: "Aline Uwase",
                phoneCode: "+254",
                phoneNumber: "712345678",
                fullPhoneNumber: "+254712345678",
              },
            },
          ],
        }}
      />,
    );

    expect(
      screen.getByText(/phone code \(\+254\) must match rwanda \(\+250\)/i),
    ).toBeInTheDocument();
  });

  it("shows a labelled pending banner with an update action", () => {
    const onStartEditing = vi.fn();
    render(
      <VerificationFlow
        {...verificationProps}
        status="pending"
        isEditing={false}
        onStartEditing={onStartEditing}
      />,
    );

    expect(screen.getAllByText(/verification pending/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /update details/i }));
    expect(onStartEditing).toHaveBeenCalledTimes(1);
  });

  it("lets verified creators keep existing details or open payout services editor without re-uploading ID", () => {
    const onStartEditing = vi.fn();
    const { rerender } = render(
      <VerificationFlow
        {...verificationProps}
        status="approved"
        isAlreadyVerified
        isEditing={false}
        onStartEditing={onStartEditing}
      />,
    );

    const buttons = screen.getAllByRole("button", { name: /update payout services/i });
    expect(buttons.length).toBeGreaterThan(0);
    fireEvent.click(buttons[0]);
    expect(onStartEditing).toHaveBeenCalledTimes(1);

    rerender(
      <VerificationFlow
        {...verificationProps}
        status="approved"
        isAlreadyVerified
        isEditing
      />,
    );

    expect(screen.queryByLabelText(/identity document/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /save payout services/i }),
    ).toBeInTheDocument();
  });
});
