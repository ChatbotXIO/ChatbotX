"use client"

import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  formatMoneyInput,
  getCurrencyFractionDigits,
  parseMoneyInput,
} from "@chatbotx.io/utils/money"
import { type ComponentProps, useState } from "react"

/**
 * An amount in the store currency. While focused it keeps what the member
 * types ("1.", "12,5"); otherwise it shows the amount with the currency's
 * decimals. Reading is `parseMoneyInput`, so the form and the server agree on
 * what was typed. `null` is an empty field.
 */
export function MoneyInput({
  value,
  currency,
  onValueChange,
  placeholder,
  ...props
}: Omit<ComponentProps<typeof Input>, "value" | "onChange" | "inputMode"> & {
  value: number | null
  currency: string
  onValueChange: (value: number | null) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown =
    draft ?? (value === null ? "" : formatMoneyInput(value, currency))
  return (
    <Input
      {...props}
      inputMode={
        getCurrencyFractionDigits(currency) > 0 ? "decimal" : "numeric"
      }
      onBlur={(event) => {
        setDraft(null)
        props.onBlur?.(event)
      }}
      onChange={(event) => {
        setDraft(event.target.value)
        onValueChange(parseMoneyInput(event.target.value, currency))
      }}
      onFocus={(event) => {
        setDraft(shown)
        props.onFocus?.(event)
      }}
      placeholder={placeholder}
      value={shown}
    />
  )
}
