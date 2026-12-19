"use client"

import type { PlatformAiReferenceRate } from "@chatbotx.io/business/ai-platform/client"
import { useFormatter, useTranslations } from "next-intl"

const rateKeys = {
  input: "aiPlatform.priceSuggestions.rates.input",
  output: "aiPlatform.priceSuggestions.rates.output",
  imageInput: "aiPlatform.priceSuggestions.rates.imageInput",
  imageOutput: "aiPlatform.priceSuggestions.rates.imageOutput",
  textInput: "aiPlatform.priceSuggestions.rates.textInput",
  textOutput: "aiPlatform.priceSuggestions.rates.textOutput",
  audioInput: "aiPlatform.priceSuggestions.rates.audioInput",
  audioOutput: "aiPlatform.priceSuggestions.rates.audioOutput",
  perMinute: "aiPlatform.priceSuggestions.rates.perMinute",
  per1MCharacters: "aiPlatform.priceSuggestions.rates.per1MCharacters",
} as const satisfies Record<PlatformAiReferenceRate["kind"], string>

/** Show official units even when the current draft expects a fixed call price. */
export function ReferenceRates({
  rates,
}: {
  rates: PlatformAiReferenceRate[]
}) {
  const t = useTranslations()
  const format = useFormatter()
  return (
    <div className="space-y-1 text-xs">
      {rates.map((rate) => (
        <p key={rate.kind}>
          {t(rateKeys[rate.kind], {
            price: format.number(rate.microUsd / 1_000_000, {
              style: "currency",
              currency: "USD",
              maximumFractionDigits: 6,
            }),
          })}
        </p>
      ))}
    </div>
  )
}
