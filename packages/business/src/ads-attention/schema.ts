import {
  adAccountBlockerValues,
  adsAttentionKinds,
  advertisingNetworks,
  messagingAdChannelTypes,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

const adAccountIdSchema = z
  .string()
  .trim()
  .min(1)
  .describe(
    "The network's ad account id: Meta `act_...`, the Google customer id or the TikTok advertiser id (as in `ads.getSyncHealth`).",
  )

export const ATTENTION_LIST_DEFAULT_LIMIT = 50
export const ATTENTION_LIST_MAX_LIMIT = 200

export const listAttentionInputSchema = z.object({
  network: advertisingNetworks
    .optional()
    .describe("Only items of this network: `meta`, `google` or `tiktok`."),
  adAccountId: adAccountIdSchema
    .optional()
    .describe("Only items of this ad account (the network's account id)."),
  kind: adsAttentionKinds
    .optional()
    .describe("Only items of this kind (see the list description)."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(ATTENTION_LIST_MAX_LIMIT)
    .default(ATTENTION_LIST_DEFAULT_LIMIT)
    .describe(
      `Items per page, 1 to ${ATTENTION_LIST_MAX_LIMIT} (default ${ATTENTION_LIST_DEFAULT_LIMIT}).`,
    ),
  cursor: z
    .string()
    .min(1)
    .optional()
    .describe("The `nextCursor` of the previous page; omit for the first."),
})
export type ListAttentionInput = z.input<typeof listAttentionInputSchema>

export const attentionSubjectLevels = z.enum([
  "account",
  "campaign",
  "adSet",
  "ad",
])
export type AttentionSubjectLevel = z.infer<typeof attentionSubjectLevels>

export const attentionItemSchema = z.object({
  id: z.string(),
  kind: adsAttentionKinds,
  network: advertisingNetworks,
  adAccountId: z.string().describe("The network's ad account id."),
  adAccountName: z
    .string()
    .nullable()
    .describe("The account's name as last synced; null when not known."),
  subject: z
    .object({
      level: attentionSubjectLevels,
      key: z
        .string()
        .describe(
          "The id of what needs attention: the ad account id for `account`, else the campaign, ad set or ad id on the network.",
        ),
      name: z
        .string()
        .nullable()
        .describe("Its name as last synced; null when not stored."),
    })
    .describe(
      "What needs attention: the ad account itself or one of its objects.",
    ),
  reasonCode: z
    .string()
    .nullable()
    .describe(
      "The network's code that says why (e.g. Meta `account_status` `2`, an `effective_status` such as `DISAPPROVED`, an `issues_info` code, our `stalled` or `reconnectRequired`); never a message. Null when none was sent.",
    ),
  openedAt: z.string().describe("When this episode opened (ISO 8601, UTC)."),
  episodeId: z
    .string()
    .describe(
      "Changes each time the item opens again after it was resolved: dedupe notifications on it.",
    ),
  fixUrl: z
    .string()
    .nullable()
    .describe(
      "A link that opens the place on the network where this is fixed, only when the network documents its address. None is documented yet, so it is null.",
    ),
})
export type AttentionItem = z.infer<typeof attentionItemSchema>

export const listAttentionOutputSchema = z.object({
  data: z.array(attentionItemSchema),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass it as `cursor` for the next page; null on the last page."),
})
export type ListAttentionOutput = z.infer<typeof listAttentionOutputSchema>

/** Why an ad account cannot run a new ad: the Meta reasons of the ad creation check, plus `accessLost` (we no longer reach the account). */
export const adAccountCheckReasons = z.enum([
  ...adAccountBlockerValues,
  "accessLost",
])
export type AdAccountCheckReason = z.infer<typeof adAccountCheckReasons>

export const checkAdAccountInputSchema = z.object({
  network: advertisingNetworks.describe(
    "The ad network of the account: `meta`, `google` or `tiktok`.",
  ),
  adAccountId: adAccountIdSchema,
  channel: messagingAdChannelTypes
    .optional()
    .describe(
      "Meta only, with `integrationId`: the channel of the connection you will create the ad through (its user's tasks on the account decide `noAdvertiseAccess` and `noPaymentMethod`). Omit both to check through the first channel connection that lists the account.",
    ),
  integrationId: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .describe("Meta only, with `channel`: the channel integration id."),
  refresh: z
    .boolean()
    .optional()
    .describe(
      "Meta only: read the account from Meta now instead of the copy cached for up to 5 minutes (ignored for a read-only token).",
    ),
})
export type CheckAdAccountInput = z.infer<typeof checkAdAccountInputSchema>

export const adAccountCheckSchema = z.object({
  network: advertisingNetworks,
  adAccountId: z.string(),
  ready: z
    .boolean()
    .nullable()
    .describe(
      "True when nothing we can see stops a new ad, false when `blockers` says what does, null when the network gives us no signal to decide (Google and TikTok when the account is not blocked: we do not read their payment or permission state).",
    ),
  checkedBy: z
    .enum(["liveRead", "storedState"])
    .describe(
      "`liveRead`: the account was read from the network (Meta, cached up to 5 minutes). `storedState`: the account as our last sync saw it (Google, TikTok).",
    ),
  accountStatus: z
    .string()
    .nullable()
    .describe(
      "The network's raw account status the check read (Meta `account_status` such as `1` or `2`, Google `ENABLED` or `SUSPENDED`, TikTok `STATUS_ENABLE`); null when not known.",
    ),
  connection: z
    .object({
      channel: messagingAdChannelTypes,
      integrationId: z.string(),
    })
    .nullable()
    .describe(
      "Meta: the channel connection the account was read through; null for the other networks.",
    ),
  blockers: z.array(
    z.object({
      reason: adAccountCheckReasons.describe(
        "`disabled`, `unsettled`, `inReview`, `closed`: Meta's account status; `unavailable`: any other status that cannot serve (Google `SUSPENDED`, `CANCELED`, `CLOSED`); `noAdvertiseAccess`: the connected user may only view reports (no ADVERTISE or MANAGE task); `noPaymentMethod`: no payment method (only said when the user may advertise); `accessLost`: we no longer reach the account, reconnect it.",
      ),
      fixUrl: z
        .string()
        .nullable()
        .describe(
          "A link to the network's page that fixes it, only when the network documents its address. None is documented yet, so it is null.",
        ),
    }),
  ),
})
export type AdAccountCheck = z.infer<typeof adAccountCheckSchema>
