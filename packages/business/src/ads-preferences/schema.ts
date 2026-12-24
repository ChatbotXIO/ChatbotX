import {
  adsOverviewCardsSchema,
  adsViewColumnsSchema,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

export const adsViewPreferencesSchema = z.object({
  columns: adsViewColumnsSchema
    .nullable()
    .describe(
      "Ads report columns, one layout for every level. Null: the default columns.",
    ),
  overviewCards: adsOverviewCardsSchema
    .nullable()
    .describe("Overview cards. Null: the default cards."),
})

/** Saves only the parts given (null resets that part); at least one. */
export const updateAdsViewPreferencesSchema = adsViewPreferencesSchema
  .partial()
  .refine(
    (input) => input.columns !== undefined || input.overviewCards !== undefined,
    { message: "Give columns, overviewCards or both" },
  )
