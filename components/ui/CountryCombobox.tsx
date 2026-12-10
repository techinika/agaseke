"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { cn } from "@/lib/cn";
import type { CountryOptionRecord } from "@/lib/payouts/methods";
import { FormField, fieldDescribedBy } from "./FormField";

export interface CountryComboboxProps {
  countries: CountryOptionRecord[];
  value: string;
  onChange: (countryCode: string, country?: CountryOptionRecord) => void;
  label?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  hint?: string;
  error?: string;
  disabled?: boolean;
  loading?: boolean;
  required?: boolean;
  id?: string;
  containerClassName?: string;
}

function matchCountry(value: string, countries: CountryOptionRecord[]): CountryOptionRecord | undefined {
  const clean = value.trim();
  if (!clean) return undefined;
  const upper = clean.toUpperCase();
  const lower = clean.toLowerCase();
  return (
    countries.find((c) => c.code.trim().toUpperCase() === upper) ??
    countries.find((c) => c.name.trim().toLowerCase() === lower) ??
    countries.find((c) => (c.id || "").trim().toUpperCase() === upper)
  );
}

export function CountryCombobox({
  countries,
  value,
  onChange,
  label,
  placeholder = "Select a country…",
  searchPlaceholder = "Search country or code…",
  emptyText = "No matching country found.",
  hint,
  error,
  disabled = false,
  loading = false,
  required = false,
  id,
  containerClassName,
}: CountryComboboxProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const listboxId = `${fieldId}-listbox`;

  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedCountry = useMemo(
    () => matchCountry(value, countries),
    [value, countries],
  );

  const filteredCountries = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return countries;
    return countries.filter((country) => {
      const name = country.name.toLowerCase();
      const code = country.code.toLowerCase();
      const phone = (country.phoneCode || "").toLowerCase();
      return name.includes(term) || code.includes(term) || phone.includes(term);
    });
  }, [countries, search]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      searchInputRef.current?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [open]);

  const handleSelect = (country: CountryOptionRecord) => {
    onChange(country.code.trim().toUpperCase(), country);
    setOpen(false);
    setSearch("");
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setActiveIndex(0);
      setOpen(true);
    }
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) =>
        filteredCountries.length === 0 ? 0 : Math.min(prev + 1, filteredCountries.length - 1),
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(prev - 1, 0));
      return;
    }
    if (event.key === "Enter" && filteredCountries[activeIndex]) {
      event.preventDefault();
      handleSelect(filteredCountries[activeIndex]);
    }
  };

  const displayLabel = selectedCountry
    ? `${selectedCountry.flag ? `${selectedCountry.flag} ` : ""}${selectedCountry.name}${selectedCountry.phoneCode ? ` (${selectedCountry.phoneCode})` : ""}`
    : value.trim() || placeholder;

  return (
    <FormField
      id={fieldId}
      label={label}
      hint={hint}
      error={error}
      required={required}
      className={containerClassName}
    >
      <div ref={rootRef} className="relative">
        <button
          ref={triggerRef}
          id={fieldId}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={listboxId}
          aria-invalid={error ? true : undefined}
          aria-describedby={fieldDescribedBy(fieldId, hint, error)}
          disabled={disabled}
          onClick={() => {
            if (disabled) return;
            setActiveIndex(0);
            setOpen((prev) => !prev);
          }}
          onKeyDown={handleTriggerKeyDown}
          className={cn(
            "flex min-h-12 w-full items-center justify-between gap-2 rounded-control border bg-surface px-4 py-2 text-left text-body outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60",
            error ? "border-danger" : "border-line-strong",
            selectedCountry || value.trim() ? "text-fg" : "text-muted-fg",
          )}
        >
          <span className="truncate">{loading ? "Loading countries…" : displayLabel}</span>
          <ChevronDown
            className={cn(
              "size-4 shrink-0 text-muted-fg transition-transform",
              open && "rotate-180",
            )}
            aria-hidden="true"
          />
        </button>

        {open && (
          <div className="absolute z-40 mt-1.5 w-full rounded-control border border-line-strong bg-surface shadow-card">
            <div className="border-b border-line p-2">
              <div className="relative flex items-center">
                <Search
                  className="pointer-events-none absolute left-3 size-4 text-muted-fg"
                  aria-hidden="true"
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setActiveIndex(0);
                  }}
                  onKeyDown={handleSearchKeyDown}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="min-h-10 w-full rounded-control border border-line bg-surface-sunken py-1.5 pl-9 pr-3 text-label text-fg placeholder:text-muted-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
                />
              </div>
            </div>

            <ul
              id={listboxId}
              role="listbox"
              aria-label={label || "Countries"}
              className="max-h-60 overflow-y-auto p-1"
            >
              {loading ? (
                <li className="px-3 py-3 text-center text-caption text-muted-fg">
                  Loading countries…
                </li>
              ) : filteredCountries.length === 0 ? (
                <li className="px-3 py-3 text-center text-caption text-muted-fg">
                  {emptyText}
                </li>
              ) : (
                filteredCountries.map((country, idx) => {
                  const isSelected =
                    selectedCountry?.code?.toUpperCase() === country.code.toUpperCase();
                  const isHighlighted = idx === activeIndex;
                  return (
                    <li
                      key={country.id || country.code}
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        handleSelect(country);
                      }}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-2 rounded-control px-3 py-2 text-label transition-colors",
                        isHighlighted ? "bg-surface-raised text-fg" : "text-fg",
                        isSelected && "bg-brand-soft font-semibold text-brand-strong",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {country.flag && (
                          <span className="shrink-0" aria-hidden="true">
                            {country.flag}
                          </span>
                        )}
                        <span className="truncate">{country.name}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-caption text-muted-fg tabular-nums">
                        <span>
                          {country.code}
                          {country.phoneCode ? ` · ${country.phoneCode}` : ""}
                        </span>
                        {isSelected && (
                          <Check className="size-4 text-brand-strong" aria-hidden="true" />
                        )}
                      </span>
                    </li>
                  );
                })
              )}
            </ul>
          </div>
        )}
      </div>
    </FormField>
  );
}
