"use client";

import { ShieldCheck } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { PageHeader } from "@/components/shell/PageHeader";
import { t } from "@/lib/i18n";
import { PayoutDetailsCard } from "./PayoutDetailsCard";
import { VerificationProgress } from "./VerificationProgress";
import { VerificationStatusBanner } from "./VerificationStatusBanner";
import type { VerificationFlowProps } from "./types";

export function VerificationFlow({
  status,
  isEditing,
  isAlreadyVerified,
  onStartEditing,
  onCancelEditing,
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
  embedded = false,
}: VerificationFlowProps & { embedded?: boolean }) {
  const content = (
    <>
      {!embedded && (
        <PageHeader
          title={t("verification.title")}
          description={t("verification.description")}
        />
      )}
      <div className={embedded ? "flex flex-col gap-5" : "mt-6 flex flex-col gap-5"}>
        <VerificationStatusBanner
          status={status}
          isEditing={isEditing}
          onStartEditing={onStartEditing}
          onCancelEditing={onCancelEditing}
          rejectionReason={rejectionReason}
        />
        {(!isAlreadyVerified || isEditing) && (
          <Card className="p-5">
            <VerificationProgress
              values={values}
              countries={countries}
              idFile={idFile}
              status={status}
              isAlreadyVerified={isAlreadyVerified}
            />
          </Card>
        )}
        <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <PayoutDetailsCard
            isEditing={isEditing}
            isAlreadyVerified={isAlreadyVerified}
            onStartEditing={onStartEditing}
            onCancelEditing={onCancelEditing}
            values={values}
            countries={countries}
            currencies={currencies}
            countryCurrencies={countryCurrencies}
            referenceLoading={referenceLoading}
            legacySummary={legacySummary}
            validationErrors={validationErrors}
            onCountryChange={onCountryChange}
            onPayoutCurrencyChange={onPayoutCurrencyChange}
            onAddMethod={onAddMethod}
            onRemoveMethod={onRemoveMethod}
            onSelectPreferred={onSelectPreferred}
            onMethodTypeChange={onMethodTypeChange}
            onBankFieldChange={onBankFieldChange}
            onMobileMoneyFieldChange={onMobileMoneyFieldChange}
            idFile={idFile}
            onFileChange={onFileChange}
            loading={loading}
            onSubmit={onSubmit}
          />
          <div className="flex flex-col gap-5">
            <Card className="p-5">
              <h2 className="flex items-center gap-2 text-body-lg font-bold text-fg">
                <ShieldCheck className="size-5 text-brand-strong" aria-hidden="true" />
                {t("verification.why.title")}
              </h2>
              <p className="mt-2 text-label leading-relaxed text-muted-fg">
                {t("verification.why.body")}
              </p>
            </Card>
          </div>
        </div>
      </div>
    </>
  );

  if (embedded) return content;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      {content}
    </div>
  );
}
