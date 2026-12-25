import type { PlatformAiChargeStatus } from "@chatbotx.io/database/partials"

export const transactionStatusKeys = {
  pending: "fields.status.pending",
  settled: "aiPlatform.transactions.settled",
  failed: "fields.status.failed",
} as const satisfies Record<PlatformAiChargeStatus, string>

const creditPattern = /^\d+(?:\.\d+)?$/
const microUsdPattern = /^\d+$/

// ECMA-402 accepts decimal strings without the loss of precision caused by
// passing large ledger amounts through IEEE-754 first.
export function formatCredits(locale: string, value: string | null) {
  if (value == null || !creditPattern.test(value)) {
    return "—"
  }
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  }).format(value as Intl.StringNumericLiteral)
}

export function formatMicroUsd(locale: string, value: string | null) {
  if (value == null || !microUsdPattern.test(value)) {
    return "—"
  }
  const digits = value.padStart(7, "0")
  const amount = `${digits.slice(0, -6)}.${digits.slice(-6)}`
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 6,
    maximumFractionDigits: 6,
  }).format(amount as Intl.StringNumericLiteral)
}

export const transactionTime = (locale: string, value: string) =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: "short",
    timeStyle: "long",
    timeZone: "UTC",
  }).format(new Date(value))
