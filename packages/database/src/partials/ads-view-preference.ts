import z from "zod"

/**
 * Saved Ads view of one user in one workspace (`AdsViewPreference`), shaped
 * like the prototype's state (`out/plan/ads-ux-flow.html`): the ordered list
 * of visible column ids, and the list of visible Overview card ids. A preset
 * is not stored: picking one replaces the list. Ids belong to the UI column
 * registry, so the server checks their shape only and the registry drops ids
 * it no longer knows. A value that no longer parses reads as unset.
 */
const adsViewIds = z
  .array(
    z
      .string()
      .regex(/^[A-Za-z0-9_.:-]{1,64}$/, "Use 1-64 letters, digits, _ . : or -"),
  )
  .max(50)

export const adsViewColumnsSchema = z.object({
  version: z.literal(1),
  // The name column always shows, so at least one metric column stays.
  visible: adsViewIds.min(1).describe("Visible column ids, in display order."),
})
export type AdsViewColumns = z.infer<typeof adsViewColumnsSchema>

export const adsOverviewCardsSchema = z.object({
  version: z.literal(1),
  // At least one card stays on, as the prototype.
  visible: adsViewIds
    .min(1)
    .describe("Visible Overview card ids, in display order."),
})
export type AdsOverviewCards = z.infer<typeof adsOverviewCardsSchema>
