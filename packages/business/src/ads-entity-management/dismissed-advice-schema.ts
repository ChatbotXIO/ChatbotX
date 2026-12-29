import { contactActivityAdProviders } from "@chatbotx.io/database/partials"
import { z } from "zod"
import { adsLevels } from "../ads-analytics/ad-performance-report-schema"

const adviceTarget = {
  network: contactActivityAdProviders.describe("The ad network."),
  level: adsLevels.describe("The level of the object the advice is about."),
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe(
      "The network's id of the object, as `ads.getEntityRecommendations` returns it.",
    ),
  adviceKey: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .describe(
      "The advice's `type` as `ads.getEntityRecommendations` returns it (advice without a `type` cannot be hidden).",
    ),
}

export const dismissAdviceInputSchema = z.object(adviceTarget)
export type DismissAdviceInput = z.infer<typeof dismissAdviceInputSchema>

export const dismissAdviceOutputSchema = z.object({
  dismissed: z.boolean(),
})

export const restoreAdviceInputSchema = z.object(adviceTarget)
export type RestoreAdviceInput = z.infer<typeof restoreAdviceInputSchema>

export const restoreAdviceOutputSchema = z.object({ restored: z.literal(true) })

export const listDismissedAdviceInputSchema = z.object({})

export const listDismissedAdviceOutputSchema = z.object({
  dismissed: z.array(
    z.object({
      network: z.string(),
      level: adsLevels,
      id: z.string(),
      adviceKey: z.string(),
      dismissedAt: z.iso.datetime(),
    }),
  ),
})
export type ListDismissedAdviceOutput = z.infer<
  typeof listDismissedAdviceOutputSchema
>
