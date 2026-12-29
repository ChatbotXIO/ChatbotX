import { contactActivityAdProviders } from "@chatbotx.io/database/partials"
import { z } from "zod"
import { adsLevels } from "../ads-analytics/ad-performance-report-schema"
import { entityChangeCodes } from "./entity-change-schema"

/** The object a delete or a duplicate names. */
const structureTarget = {
  network: contactActivityAdProviders.describe(
    "The ad network. `meta` deletes and duplicates a campaign, ad set or ad; `tiktok` duplicates a campaign (an asynchronous copy task, no delete yet); any other network answers `notSupported`.",
  ),
  level: adsLevels.describe("The object's level: campaign, ad set or ad."),
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe(
      "The network's id of the object, as `ads.getAttributedAds` returns it. It must belong to an ad account the workspace's own connections reach.",
    ),
}

/** Why a delete or a duplicate was refused: the change codes plus the ones only a copy has (`deepCopyTooLarge`; TikTok `copyNotAvailable`: its copy is not available for this campaign type, or TikTok has not enabled it for the app; `deepCopyRequired`: TikTok's copy always carries what is inside the campaign, so send `deepCopy: true`). */
export const duplicateEntityCodes = z.enum([
  ...entityChangeCodes.options,
  "deepCopyTooLarge",
  "copyNotAvailable",
  "deepCopyRequired",
])
export type DuplicateEntityCode = z.infer<typeof duplicateEntityCodes>

export const DELETE_ENTITY_PROCEDURE = "ads.deleteEntity"
export const DUPLICATE_ENTITY_PROCEDURE = "ads.duplicateEntity"

/** The most child ads Meta copies in one synchronous deep copy (Ad Campaign Group and Ad Campaign `copies` references); more needs an asynchronous call, which is not built. */
export const META_SYNC_DEEP_COPY_MAX_ADS = 3

export const previewDeleteInputSchema = z.object(structureTarget)
export type PreviewDeleteInput = z.infer<typeof previewDeleteInputSchema>

export const previewDeleteOutputSchema = z.object({
  id: z.string(),
  adAccountId: z.string().nullable(),
  name: z
    .string()
    .nullable()
    .describe(
      "The object's name as the network shows it now: what a person types to confirm the delete.",
    ),
  childCounts: z
    .object({ adSets: z.number().int(), ads: z.number().int() })
    .nullable()
    .describe(
      "What the delete takes with it, from our synced copy (the network deletes a campaign's ad sets and ads, and an ad set's ads, with it); null when it was refused before. An ad has none.",
    ),
  refused: entityChangeCodes
    .nullable()
    .describe(
      "Why it would be refused (nothing is sent); null when it can be applied. No token is issued then.",
    ),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
  previewToken: z
    .string()
    .nullable()
    .describe("Pass it to `ads.deleteEntity`; null when refused."),
  expiresInSeconds: z.number().int().nullable(),
})
export type PreviewDeleteOutput = z.infer<typeof previewDeleteOutputSchema>

export const deleteEntityInputSchema = z.object({
  ...structureTarget,
  previewToken: z
    .string()
    .max(128)
    .optional()
    .describe(
      "The `previewToken` of `ads.previewDeleteEntity` for exactly this object (valid 10 minutes, works once). Without a valid one the delete is refused with `previewRequired` and nothing is sent.",
    ),
})
export type DeleteEntityInput = z.infer<typeof deleteEntityInputSchema>

export const deleteEntityResultSchema = z.object({
  id: z.string(),
  outcome: z
    .enum(["deleted", "rejected", "unverified"])
    .describe(
      "`deleted`: the network confirmed the delete (it cannot be undone through the API); `rejected`: nothing was deleted (`code`); `unverified`: the delete may or may not have happened, look at the object in the network's own tool before trying again (we never send it twice).",
    ),
  adAccountId: z.string().nullable(),
  code: entityChangeCodes.optional(),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
})
export type DeleteEntityResult = z.infer<typeof deleteEntityResultSchema>

export const deleteEntityOutputSchema = z.object({
  result: deleteEntityResultSchema,
})
export type DeleteEntityOutput = z.infer<typeof deleteEntityOutputSchema>

export const duplicateEntityInputSchema = z
  .object({
    ...structureTarget,
    deepCopy: z
      .boolean()
      .optional()
      .describe(
        `Also copy the children (campaign: its ad sets and ads; ad set: its ads). Only while the object has at most ${META_SYNC_DEEP_COPY_MAX_ADS} ads in all (Meta's limit for a synchronous copy; more is refused with \`deepCopyTooLarge\`). Not for an ad. Default false: only the object itself is copied. TikTok cannot copy a campaign without what is inside: it answers \`deepCopyRequired\` unless \`deepCopy\` is true (and has no limit on the number of ads).`,
      ),
  })
  .refine((input) => input.level !== "ad" || input.deepCopy !== true, {
    message: "An ad has no children to copy: leave `deepCopy` out",
    path: ["deepCopy"],
  })
export type DuplicateEntityInput = z.infer<typeof duplicateEntityInputSchema>

export const duplicateEntityResultSchema = z.object({
  id: z.string(),
  outcome: z
    .enum(["created", "accepted", "rejected", "unverified"])
    .describe(
      "`created`: the network made a PAUSED copy (`copyId`); `accepted`: the network took the copy as a task (`taskId`) and makes it later, the new id appears in the change history when the task is done (we poll it, never send it twice); `rejected`: no copy was made (`code`); `unverified`: a copy may or may not have been made, check Ads Manager for a copy before trying again (we never send it twice).",
    ),
  adAccountId: z.string().nullable(),
  copyId: z
    .string()
    .nullable()
    .describe(
      "The network's id of the copy (a campaign, ad set or ad, as the object copied); null unless `created`.",
    ),
  taskId: z
    .string()
    .nullable()
    .optional()
    .describe("Only on `accepted`: the network's copy task id."),
  code: duplicateEntityCodes.optional(),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
})
export type DuplicateEntityResult = z.infer<typeof duplicateEntityResultSchema>

export const duplicateEntityOutputSchema = z.object({
  result: duplicateEntityResultSchema,
})
export type DuplicateEntityOutput = z.infer<typeof duplicateEntityOutputSchema>
