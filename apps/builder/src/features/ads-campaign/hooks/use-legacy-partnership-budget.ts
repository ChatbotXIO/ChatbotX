"use client"

import { metaMinorToMajor } from "@chatbotx.io/integration-facebook-ads/messaging-ads/currency"
import { useEffect } from "react"
import type { UseFormReturn } from "react-hook-form"
import type { PartnershipDraft } from "../lib/partnership-draft-storage"

/**
 * A draft saved with the budget in Meta minor units becomes an amount once the
 * ad account's currency is known. The request is the same, so the draft keeps
 * its idempotency key (any edit would otherwise make a new one).
 */
export function useLegacyPartnershipBudget(input: {
  form: UseFormReturn<PartnershipDraft>
  currency: string | undefined
}): void {
  const { form, currency } = input
  const legacy = form.watch("legacyBudgetMinorUnits")

  // biome-ignore lint/correctness/useExhaustiveDependencies: `form` is stable
  useEffect(() => {
    if (legacy === undefined || !currency) {
      return
    }
    const key = form.getValues("idempotencyKey")
    form.setValue("dailyBudgetAmount", metaMinorToMajor(legacy, currency))
    form.setValue("legacyBudgetMinorUnits", undefined)
    form.setValue("idempotencyKey", key)
  }, [legacy, currency])
}
