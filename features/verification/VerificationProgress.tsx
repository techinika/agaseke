import { Check } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { resolveCountryFromDbList, validatePayoutMethods } from "@/lib/payouts/methods";
import type { VerificationFlowProps } from "./types";

type Props = Pick<
  VerificationFlowProps,
  "values" | "countries" | "idFile" | "status" | "isAlreadyVerified"
>;

export function VerificationProgress({
  values,
  countries,
  idFile,
  status,
  isAlreadyVerified,
}: Props) {
  const selectedCountry = resolveCountryFromDbList(values.country, countries) ?? (
    values.country ? { code: values.country, name: values.country } : undefined
  );
  const countryAndCurrencyDone = Boolean(values.country && values.payoutCurrency);
  const methodsDone = validatePayoutMethods(
    values.payoutMethods,
    selectedCountry,
  ).valid;
  const documentDone =
    isAlreadyVerified ||
    Boolean(idFile) ||
    status === "pending" ||
    status === "approved";

  const steps = isAlreadyVerified
    ? [
        { label: t("verification.steps.countryCurrency"), done: countryAndCurrencyDone },
        { label: t("verification.steps.methods"), done: methodsDone },
      ]
    : [
        { label: t("verification.steps.countryCurrency"), done: countryAndCurrencyDone },
        { label: t("verification.steps.methods"), done: methodsDone },
        { label: t("verification.steps.document"), done: documentDone },
      ];

  const current = steps.findIndex((step) => !step.done);
  const active = current === -1 ? steps.length : current + 1;
  const label = t("verification.progress", { current: active, total: steps.length });

  return (
    <div>
      <p className="mb-2 text-caption font-semibold text-muted-fg">{label}</p>
      <ol
        className={cn(
          "grid gap-2",
          steps.length === 2 ? "grid-cols-2" : "grid-cols-3",
        )}
        aria-label={label}
      >
        {steps.map((step, index) => (
          <li
            key={step.label}
            aria-current={index + 1 === active ? "step" : undefined}
            className="flex flex-col gap-2"
          >
            <span
              className={cn(
                "h-2 w-full rounded-pill",
                step.done ? "bg-success" : "bg-surface-sunken",
              )}
              aria-hidden="true"
            />
            <span className="flex items-center gap-1 text-caption text-muted-fg">
              {step.done && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
              <span className={cn(index + 1 === active && "font-semibold text-fg")}>
                {step.label}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
