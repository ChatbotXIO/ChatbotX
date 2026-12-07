import {
  metaCapiCurrencySchema,
  metaCapiValueSchema,
} from "@chatbotx.io/utils/meta-capi"
import {
  type MetaConversionsErrorBody,
  metaConversionsErrorBody,
} from "./errors"
import { eventRequiresValue } from "./event-names"

const supportedCurrencies: ReadonlySet<string> = new Set(
  Intl.supportedValuesOf("currency"),
)

/** A positive plain decimal such as `19.99`; null when `raw` is not one. */
export const parsePositiveValue = (raw: unknown): string | null => {
  const parsed = metaCapiValueSchema.safeParse(raw)
  return parsed.success && Number(parsed.data) > 0 ? parsed.data : null
}

/** An upper-case ISO 4217 code the platform knows; null when `raw` is not one. */
export const parseSupportedCurrency = (raw: unknown): string | null => {
  const parsed = metaCapiCurrencySchema.safeParse(raw)
  return parsed.success && supportedCurrencies.has(parsed.data)
    ? parsed.data
    : null
}

export type MoneyResult =
  | { ok: true; value: string | null; currency: string | null }
  | { ok: false; error: MetaConversionsErrorBody }

/**
 * The value and currency an event is sent with, for every path that takes them
 * from a caller (offline route, file import): the value is a positive plain
 * decimal; the currency is the event's own, else `defaultCurrency`, else the
 * store's (read only when a value needs one), and a supported ISO code; no value
 * means no currency; a Purchase needs both.
 */
export async function resolveMoney(input: {
  value: string | null | undefined
  currency: string | null | undefined
  defaultCurrency?: string
  storeCurrency: () => Promise<string>
  eventName: string
}): Promise<MoneyResult> {
  let value: string | null = null
  if (input.value !== null && input.value !== undefined) {
    value = parsePositiveValue(input.value)
    if (value === null) {
      return { ok: false, error: metaConversionsErrorBody("valueInvalid") }
    }
  }
  let currency: string | null = null
  if (value !== null) {
    currency = parseSupportedCurrency(
      input.currency ?? input.defaultCurrency ?? (await input.storeCurrency()),
    )
    if (currency === null) {
      return { ok: false, error: metaConversionsErrorBody("currencyInvalid") }
    }
  }
  if (eventRequiresValue(input.eventName) && currency === null) {
    return {
      ok: false,
      error: metaConversionsErrorBody(
        "valueInvalid",
        `${input.eventName} needs a value and a currency: send value, products or orderNumber.`,
      ),
    }
  }
  return { ok: true, value, currency }
}
