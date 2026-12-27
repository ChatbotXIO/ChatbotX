/** Display credits consistently, without converting exact amounts to floats. */
export function formatAiCredit(value: string, locale: string) {
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 })
  // Number is used only to recognize sub-milli amounts; formatting still uses
  // the original decimal string, including for values above Number.MAX_SAFE_INTEGER.
  const smallAmount = Number(value)
  if (smallAmount > 0 && smallAmount < 0.001) {
    return `<${format.format(0.001)}`
  }
  if (smallAmount < 0 && smallAmount > -0.001) {
    return `>${format.format(-0.001)}`
  }
  if (smallAmount === 0) {
    return format.format(0)
  }
  return format.format(value as Intl.StringNumericLiteral)
}

/** Quota precision is retained in tooltips; ledger amounts have three decimals. */
export function formatExactAiCredit(value: string, locale: string) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(
    value as Intl.StringNumericLiteral,
  )
}
