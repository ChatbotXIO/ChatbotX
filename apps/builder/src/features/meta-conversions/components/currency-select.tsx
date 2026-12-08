"use client"

import { useTranslations } from "next-intl"
import { OptionSelect } from "@/features/pipelines/components/shared/option-select"
import { useCurrencyOptions } from "@/hooks/use-currency-options"

type CurrencySelectProps = {
  disabled?: boolean
  onValueChange: (currency: string) => void
  /** An ISO 4217 code; `""` shows `placeholder`. */
  value: string
  /** Shown while no currency is chosen. */
  placeholder?: string
  className?: string
}

/**
 * A currency picked from the ISO 4217 list the runtime knows, so no value can be
 * a malformed code. The list is read when the select is shown, not before.
 */
export function CurrencySelect({
  disabled,
  onValueChange,
  value,
  placeholder,
  className = "w-20 shrink-0",
}: CurrencySelectProps) {
  const t = useTranslations()
  const options = useCurrencyOptions(value)
  return (
    <OptionSelect
      ariaLabel={t("metaConversions.manualSignal.currencyLabel")}
      className={className}
      disabled={disabled}
      onValueChange={onValueChange}
      options={options}
      placeholder={placeholder}
      renderValue={(code) => code}
      value={value}
    />
  )
}
