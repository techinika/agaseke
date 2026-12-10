"use client";

import { useMemo } from "react";
import {
  Building2,
  CheckCircle2,
  FileCheck2,
  Plus,
  Smartphone,
  Star,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { CountryCombobox } from "@/components/ui/CountryCombobox";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { CURRENCY_LIST } from "@/lib/money";
import {
  doesPhoneCodeMatchCountry,
  normalizeDialCode,
  resolveCountryFromDbList,
  type PayoutMethod,
} from "@/lib/payouts/methods";
import type { VerificationFlowProps } from "./types";

type Props = Pick<
  VerificationFlowProps,
  | "isEditing"
  | "isAlreadyVerified"
  | "onStartEditing"
  | "onCancelEditing"
  | "values"
  | "countries"
  | "currencies"
  | "countryCurrencies"
  | "referenceLoading"
  | "legacySummary"
  | "validationErrors"
  | "onCountryChange"
  | "onPayoutCurrencyChange"
  | "onAddMethod"
  | "onRemoveMethod"
  | "onSelectPreferred"
  | "onMethodTypeChange"
  | "onBankFieldChange"
  | "onMobileMoneyFieldChange"
  | "idFile"
  | "onFileChange"
  | "loading"
  | "onSubmit"
>;

const MOMO_PROVIDER_SUGGESTIONS = [
  "MTN Mobile Money",
  "Airtel Money",
  "M-Pesa",
  "Orange Money",
  "Tigo Pesa",
  "Wave",
  "Moov Money",
];

function formatLegacyPreference(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === "bank" || lower === "bank_transfer") return "Bank Transfer";
  if (lower === "airtel") return "Airtel Money";
  if (lower === "momo" || lower === "mobile_money") return "Mobile Money";
  return raw || "Mobile Money";
}

function ReadOnlyMethodItem({
  method,
  countries,
}: {
  method: PayoutMethod;
  countries: VerificationFlowProps["countries"];
}) {
  if (method.type === "bank" && method.bank) {
    const bankCountry = resolveCountryFromDbList(method.bank.bankCountry, countries);
    return (
      <div className="rounded-control border border-line bg-surface-raised p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Building2 className="size-4 text-brand-strong" aria-hidden="true" />
            <span className="text-label font-bold text-fg">
              {method.bank.bankName || "Bank transfer"}
            </span>
          </div>
          {method.isPreferred && (
            <Badge tone="brand">
              <Star className="size-3" aria-hidden="true" />
              {t("verification.form.preferred")}
            </Badge>
          )}
        </div>
        <dl className="mt-3 grid grid-cols-1 gap-2 text-caption sm:grid-cols-2">
          <div>
            <dt className="text-muted-fg">Account holder</dt>
            <dd className="font-semibold text-fg">{method.bank.accountHolderName || "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-fg">Account / IBAN</dt>
            <dd className="font-mono font-semibold text-fg">{method.bank.accountNumber || method.bank.iban || "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-fg">SWIFT / BIC</dt>
            <dd className="font-mono text-fg">{method.bank.swiftBic || "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-fg">Bank country</dt>
            <dd className="text-fg">
              {bankCountry ? `${bankCountry.flag ? `${bankCountry.flag} ` : ""}${bankCountry.name}` : method.bank.bankCountry || "—"}
            </dd>
          </div>
          {method.bank.routingCode && (
            <div>
              <dt className="text-muted-fg">Routing / Sort code</dt>
              <dd className="font-mono text-fg">{method.bank.routingCode}</dd>
            </div>
          )}
          {method.bank.intermediarySwift && (
            <div>
              <dt className="text-muted-fg">Intermediary SWIFT</dt>
              <dd className="font-mono text-fg">{method.bank.intermediarySwift}</dd>
            </div>
          )}
        </dl>
      </div>
    );
  }

  return (
    <div className="rounded-control border border-line bg-surface-raised p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Smartphone className="size-4 text-brand-strong" aria-hidden="true" />
          <span className="text-label font-bold text-fg">
            {method.mobileMoney?.provider || "Mobile Money"}
          </span>
        </div>
        {method.isPreferred && (
          <Badge tone="brand">
            <Star className="size-3" aria-hidden="true" />
            {t("verification.form.preferred")}
          </Badge>
        )}
      </div>
      <dl className="mt-3 grid grid-cols-1 gap-2 text-caption sm:grid-cols-2">
        <div>
          <dt className="text-muted-fg">Account name</dt>
          <dd className="font-semibold text-fg">{method.mobileMoney?.accountName || "—"}</dd>
        </div>
        <div>
          <dt className="text-muted-fg">Mobile money number</dt>
          <dd className="font-mono font-semibold text-fg">
            {method.mobileMoney?.fullPhoneNumber || method.mobileMoney?.phoneNumber || "—"}
          </dd>
        </div>
      </dl>
    </div>
  );
}

export function PayoutDetailsCard({
  isEditing,
  isAlreadyVerified,
  onStartEditing,
  onCancelEditing,
  values,
  countries,
  currencies,
  countryCurrencies,
  referenceLoading = false,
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
}: Props) {
  const selectedCountry = useMemo(
    () => resolveCountryFromDbList(values.country, countries),
    [values.country, countries],
  );

  const phoneCodeOptions = useMemo(() => {
    const items = countries
      .map((c) => ({
        code: c.code,
        name: c.name,
        flag: c.flag || "",
        phoneCode: normalizeDialCode(c.phoneCode),
      }))
      .filter((c) => Boolean(c.phoneCode));
    return items;
  }, [countries]);

  const { recommendedCurrencies, otherCurrencies } = useMemo(() => {
    const enabledFromDb = currencies.filter((c) => c.enabled !== false && Boolean(c.code));
    const sourceCurrencies =
      enabledFromDb.length > 0
        ? enabledFromDb
        : CURRENCY_LIST.map((c) => ({
            code: c.code,
            name: c.name,
            symbol: c.symbol,
            enabled: true,
          }));

    const selectedCountryCode = (selectedCountry?.code || values.country || "").trim().toUpperCase();
    const mappedCodes = new Set(
      countryCurrencies
        .filter((m) => String(m.countryCode || "").trim().toUpperCase() === selectedCountryCode)
        .map((m) => String(m.currencyCode || "").trim().toUpperCase()),
    );

    const recommended = sourceCurrencies.filter((c) =>
      mappedCodes.has(String(c.code).trim().toUpperCase()),
    );
    const other = sourceCurrencies.filter(
      (c) => !mappedCodes.has(String(c.code).trim().toUpperCase()),
    );
    return { recommendedCurrencies: recommended, otherCurrencies: other };
  }, [currencies, countryCurrencies, selectedCountry?.code, values.country]);

  // Read-only view for already-verified creators who keep their existing setup as-is
  if (isAlreadyVerified && !isEditing) {
    const hasMultiMethods = values.payoutMethods.length > 0 && (
      Boolean(values.payoutMethods[0]?.bank?.accountNumber) ||
      Boolean(values.payoutMethods[0]?.mobileMoney?.phoneNumber)
    );
    const resolvedCountryName = selectedCountry
      ? `${selectedCountry.flag ? `${selectedCountry.flag} ` : ""}${selectedCountry.name}`
      : legacySummary?.country || values.country || "—";

    return (
      <Card className="p-5 sm:p-7">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-title font-bold text-fg">
              {t("verification.form.verifiedTitle")}
            </h2>
            <p className="mt-1 text-label text-muted-fg">
              {t("verification.form.verifiedHint")}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={onStartEditing}>
            {t("verification.status.updatePayouts")}
          </Button>
        </div>

        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 rounded-control border border-line bg-surface-sunken p-4 text-label sm:grid-cols-2">
            <div>
              <p className="text-caption text-muted-fg">{t("verification.form.country")}</p>
              <p className="font-semibold text-fg">{resolvedCountryName}</p>
            </div>
            <div>
              <p className="text-caption text-muted-fg">
                {t("verification.form.payoutCurrency")}
              </p>
              <p className="font-semibold text-fg">
                {values.payoutCurrency || legacySummary?.payoutCurrency || "Default creator currency"}
              </p>
            </div>
          </div>

          {hasMultiMethods ? (
            <div className="space-y-3">
              <p className="text-caption font-semibold uppercase tracking-wider text-muted-fg">
                {t("verification.form.methodsTitle")} ({values.payoutMethods.length})
              </p>
              {values.payoutMethods.map((method) => (
                <ReadOnlyMethodItem
                  key={method.id}
                  method={method}
                  countries={countries}
                />
              ))}
            </div>
          ) : legacySummary ? (
            <div className="rounded-control border border-line bg-surface-raised p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-label font-bold text-fg">
                  {formatLegacyPreference(legacySummary.payoutPreference)}
                </span>
                <Badge tone="success">
                  <CheckCircle2 className="size-3" aria-hidden="true" />
                  Active destination
                </Badge>
              </div>
              <dl className="mt-3 grid grid-cols-1 gap-2 text-caption sm:grid-cols-2">
                <div>
                  <dt className="text-muted-fg">Provider / Bank</dt>
                  <dd className="font-semibold text-fg">{legacySummary.bankName || "—"}</dd>
                </div>
                <div>
                  <dt className="text-muted-fg">Account name</dt>
                  <dd className="font-semibold text-fg">{legacySummary.accountName || "—"}</dd>
                </div>
                <div>
                  <dt className="text-muted-fg">Account / Phone number</dt>
                  <dd className="font-mono font-semibold text-fg">
                    {legacySummary.accountNumber || "—"}
                  </dd>
                </div>
                {legacySummary.swiftCode && legacySummary.swiftCode !== "N/A" && (
                  <div>
                    <dt className="text-muted-fg">SWIFT / BIC</dt>
                    <dd className="font-mono text-fg">{legacySummary.swiftCode}</dd>
                  </div>
                )}
              </dl>
            </div>
          ) : (
            <p className="rounded-control border border-line bg-surface-raised p-4 text-label text-muted-fg">
              No payout method details recorded yet. Click &ldquo;{t("verification.status.updatePayouts")}&rdquo; to add one.
            </p>
          )}
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-5 sm:p-7">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-title font-bold text-fg">
            {isAlreadyVerified
              ? t("verification.form.verifiedTitle")
              : t("verification.form.title")}
          </h2>
          <p className="mt-1 text-label text-muted-fg">
            {t("verification.form.editingHint")}
          </p>
        </div>
      </div>

      <form
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <CountryCombobox
            id="verification-country"
            label={t("verification.form.country")}
            placeholder={t("verification.form.countryPlaceholder")}
            countries={countries}
            value={values.country}
            disabled={!isEditing}
            loading={referenceLoading}
            error={validationErrors?.country}
            onChange={(code) => onCountryChange(code)}
            required
          />

          <Select
            id="verification-payout-currency"
            label={t("verification.form.payoutCurrency")}
            hint={t("verification.form.payoutCurrencyHint")}
            value={values.payoutCurrency}
            disabled={!isEditing}
            error={validationErrors?.payoutCurrency}
            onChange={(event) => onPayoutCurrencyChange(event.target.value)}
            required
          >
            <option value="">{t("verification.form.payoutCurrencyPlaceholder")}</option>
            {recommendedCurrencies.length > 0 && (
              <optgroup
                label={
                  selectedCountry
                    ? `Recommended for ${selectedCountry.name}`
                    : "Recommended currencies"
                }
              >
                {recommendedCurrencies.map((currency) => (
                  <option key={currency.code} value={currency.code}>
                    {currency.code} - {currency.name}
                    {currency.symbol ? ` (${currency.symbol})` : ""}
                  </option>
                ))}
              </optgroup>
            )}
            {otherCurrencies.length > 0 && (
              <optgroup
                label={
                  recommendedCurrencies.length > 0
                    ? "Other supported currencies"
                    : "Supported currencies"
                }
              >
                {otherCurrencies.map((currency) => (
                  <option key={currency.code} value={currency.code}>
                    {currency.code} - {currency.name}
                    {currency.symbol ? ` (${currency.symbol})` : ""}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
        </div>

        <div className="space-y-4 border-t border-line pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-body-lg font-bold text-fg">
                {t("verification.form.methodsTitle")}
              </h3>
              <p className="text-caption text-muted-fg">
                {t("verification.form.methodsHint")}
              </p>
            </div>
            {isEditing && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  leadingIcon={<Plus className="size-4" aria-hidden="true" />}
                  onClick={() => onAddMethod("bank")}
                >
                  Add bank
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  leadingIcon={<Plus className="size-4" aria-hidden="true" />}
                  onClick={() => onAddMethod("mobile_money")}
                >
                  Add mobile money
                </Button>
              </div>
            )}
          </div>

          {validationErrors?.form && (
            <p role="alert" className="text-label font-medium text-danger">
              {validationErrors.form}
            </p>
          )}

          <div className="space-y-4">
            {values.payoutMethods.map((method, index) => {
              const methodErrors = validationErrors?.methods?.[method.id] || {};
              const momoDialCheck =
                method.type === "mobile_money" && method.mobileMoney?.phoneCode
                  ? doesPhoneCodeMatchCountry(
                      method.mobileMoney.phoneCode,
                      selectedCountry,
                    )
                  : null;
              const livePhoneCodeError =
                methodErrors.phoneCode ||
                (momoDialCheck && !momoDialCheck.matched
                  ? momoDialCheck.reason
                  : undefined);

              return (
                <div
                  key={method.id}
                  className={cn(
                    "space-y-4 rounded-card border p-4 sm:p-5",
                    method.isPreferred
                      ? "border-brand-strong/40 bg-surface-raised/60"
                      : "border-line bg-surface-sunken",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-label font-bold text-fg">
                        Payout option {index + 1}
                      </span>
                      {method.isPreferred ? (
                        <Badge tone="brand">
                          <Star className="size-3" aria-hidden="true" />
                          {t("verification.form.preferred")}
                        </Badge>
                      ) : (
                        isEditing && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => onSelectPreferred(method.id)}
                          >
                            <Star className="size-3.5" aria-hidden="true" />
                            {t("verification.form.setPreferred")}
                          </Button>
                        )
                      )}
                    </div>

                    {isEditing && values.payoutMethods.length > 1 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => onRemoveMethod(method.id)}
                        aria-label={`Remove payout option ${index + 1}`}
                        className="text-danger hover:text-danger"
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                        {t("verification.form.removeMethod")}
                      </Button>
                    )}
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <Select
                      id={`payout-method-type-${method.id}`}
                      label={t("verification.form.mode")}
                      value={method.type}
                      disabled={!isEditing}
                      onChange={(event) =>
                        onMethodTypeChange(
                          method.id,
                          event.target.value === "bank" ? "bank" : "mobile_money",
                        )
                      }
                      containerClassName="sm:col-span-2"
                    >
                      <option value="bank">{t("verification.form.modeBank")}</option>
                      <option value="mobile_money">{t("verification.form.modeMomo")}</option>
                    </Select>

                    {method.type === "bank" ? (
                      <>
                        <Input
                          id={`bank-holder-${method.id}`}
                          label={t("verification.form.accountName")}
                          value={method.bank?.accountHolderName || ""}
                          disabled={!isEditing}
                          error={methodErrors.accountHolderName}
                          autoComplete="off"
                          onChange={(event) =>
                            onBankFieldChange(
                              method.id,
                              "accountHolderName",
                              event.target.value,
                            )
                          }
                          required
                        />
                        <Input
                          id={`bank-name-${method.id}`}
                          label="Bank name"
                          value={method.bank?.bankName || ""}
                          disabled={!isEditing}
                          error={methodErrors.bankName}
                          autoComplete="off"
                          onChange={(event) =>
                            onBankFieldChange(method.id, "bankName", event.target.value)
                          }
                          required
                        />
                        <Input
                          id={`bank-account-${method.id}`}
                          label={t("verification.form.accountNumber")}
                          value={method.bank?.accountNumber || ""}
                          disabled={!isEditing}
                          error={methodErrors.accountNumber}
                          autoComplete="off"
                          onChange={(event) =>
                            onBankFieldChange(
                              method.id,
                              "accountNumber",
                              event.target.value,
                            )
                          }
                          required
                        />
                        <Input
                          id={`bank-swift-${method.id}`}
                          label={t("verification.form.swift")}
                          hint={t("verification.form.swiftHint")}
                          value={method.bank?.swiftBic || ""}
                          disabled={!isEditing}
                          error={methodErrors.swiftBic}
                          autoComplete="off"
                          className="font-mono uppercase"
                          onChange={(event) =>
                            onBankFieldChange(
                              method.id,
                              "swiftBic",
                              event.target.value.toUpperCase(),
                            )
                          }
                          required
                        />
                        <CountryCombobox
                          id={`bank-country-${method.id}`}
                          label={t("verification.form.bankCountry")}
                          placeholder={t("verification.form.countryPlaceholder")}
                          countries={countries}
                          value={method.bank?.bankCountry || values.country}
                          disabled={!isEditing}
                          loading={referenceLoading}
                          error={methodErrors.bankCountry}
                          onChange={(code) =>
                            onBankFieldChange(method.id, "bankCountry", code)
                          }
                          required
                        />
                        <Input
                          id={`bank-routing-${method.id}`}
                          label={t("verification.form.routingCode")}
                          hint={t("verification.form.routingCodeHint")}
                          value={method.bank?.routingCode || ""}
                          disabled={!isEditing}
                          autoComplete="off"
                          className="font-mono"
                          onChange={(event) =>
                            onBankFieldChange(
                              method.id,
                              "routingCode",
                              event.target.value,
                            )
                          }
                        />
                        <Input
                          id={`bank-city-${method.id}`}
                          label={t("verification.form.bankCity")}
                          value={method.bank?.bankCity || ""}
                          disabled={!isEditing}
                          autoComplete="off"
                          onChange={(event) =>
                            onBankFieldChange(method.id, "bankCity", event.target.value)
                          }
                        />
                        <Input
                          id={`bank-intermediary-${method.id}`}
                          label={t("verification.form.intermediarySwift")}
                          value={method.bank?.intermediarySwift || ""}
                          disabled={!isEditing}
                          error={methodErrors.intermediarySwift}
                          autoComplete="off"
                          className="font-mono uppercase"
                          onChange={(event) =>
                            onBankFieldChange(
                              method.id,
                              "intermediarySwift",
                              event.target.value.toUpperCase(),
                            )
                          }
                        />
                        <Input
                          id={`bank-address-${method.id}`}
                          label={t("verification.form.bankAddress")}
                          value={method.bank?.bankAddress || ""}
                          disabled={!isEditing}
                          autoComplete="off"
                          containerClassName="sm:col-span-2"
                          onChange={(event) =>
                            onBankFieldChange(
                              method.id,
                              "bankAddress",
                              event.target.value,
                            )
                          }
                        />
                      </>
                    ) : (
                      <>
                        <Input
                          id={`momo-provider-${method.id}`}
                          label={t("verification.form.momoProvider")}
                          placeholder="e.g. MTN Mobile Money, M-Pesa"
                          list={`momo-providers-${method.id}`}
                          value={method.mobileMoney?.provider || ""}
                          disabled={!isEditing}
                          error={methodErrors.provider}
                          onChange={(event) =>
                            onMobileMoneyFieldChange(
                              method.id,
                              "provider",
                              event.target.value,
                            )
                          }
                          required
                        />
                        <datalist id={`momo-providers-${method.id}`}>
                          {MOMO_PROVIDER_SUGGESTIONS.map((provider) => (
                            <option key={provider} value={provider} />
                          ))}
                        </datalist>

                        <Input
                          id={`momo-name-${method.id}`}
                          label={t("verification.form.momoAccountName")}
                          value={method.mobileMoney?.accountName || ""}
                          disabled={!isEditing}
                          error={methodErrors.accountName}
                          autoComplete="off"
                          onChange={(event) =>
                            onMobileMoneyFieldChange(
                              method.id,
                              "accountName",
                              event.target.value,
                            )
                          }
                          required
                        />

                        <Select
                          id={`momo-phone-code-${method.id}`}
                          label={t("verification.form.momoPhoneCode")}
                          value={normalizeDialCode(method.mobileMoney?.phoneCode || "")}
                          disabled={!isEditing}
                          error={livePhoneCodeError}
                          hint={
                            !livePhoneCodeError && momoDialCheck?.matched && selectedCountry
                              ? `Matches ${selectedCountry.name} (${momoDialCheck.chosenCode})`
                              : undefined
                          }
                          onChange={(event) =>
                            onMobileMoneyFieldChange(
                              method.id,
                              "phoneCode",
                              event.target.value,
                            )
                          }
                          required
                        >
                          <option value="">Select code…</option>
                          {phoneCodeOptions.map((item) => (
                            <option
                              key={`${item.code}-${item.phoneCode}`}
                              value={item.phoneCode}
                            >
                              {item.phoneCode} ({item.flag ? `${item.flag} ` : ""}
                              {item.name})
                            </option>
                          ))}
                        </Select>

                        <Input
                          id={`momo-phone-number-${method.id}`}
                          label={t("verification.form.momoPhoneNumber")}
                          placeholder="780 000 000"
                          type="tel"
                          inputMode="tel"
                          autoComplete="tel-national"
                          value={method.mobileMoney?.phoneNumber || ""}
                          disabled={!isEditing}
                          error={methodErrors.phoneNumber}
                          onChange={(event) =>
                            onMobileMoneyFieldChange(
                              method.id,
                              "phoneNumber",
                              event.target.value,
                            )
                          }
                          required
                        />
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {!isAlreadyVerified && (
          <div className="space-y-2 border-t border-line pt-5">
            <Input
              id="verification-document"
              label={t("verification.form.document")}
              hint={
                idFile
                  ? t("verification.form.documentSelected", { name: idFile.name })
                  : undefined
              }
              error={validationErrors?.idFile}
              type="file"
              accept="image/*,application/pdf"
              disabled={!isEditing}
              required={isEditing}
              leading={<FileCheck2 className="size-4" aria-hidden="true" />}
              onChange={(event) => onFileChange(event.target.files?.[0] ?? null)}
            />
            <p className="text-caption leading-relaxed text-muted-fg">
              {t("verification.form.documentHint")}
            </p>
          </div>
        )}

        {isEditing && (
          <div className="flex flex-col gap-3 sm:flex-row">
            {isAlreadyVerified && onCancelEditing && (
              <Button
                type="button"
                variant="secondary"
                size="lg"
                onClick={onCancelEditing}
                disabled={loading}
              >
                {t("common.cancel")}
              </Button>
            )}
            <Button type="submit" size="lg" fullWidth loading={loading}>
              {isAlreadyVerified
                ? t("verification.form.savePayouts")
                : t("verification.form.submit")}
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}
