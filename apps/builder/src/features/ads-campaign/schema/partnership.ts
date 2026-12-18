import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { messagingAdCampaignSchema, messagingAdSetSchema } from "./wizard"

const MAX_PARTNERSHIP_CONTENT_PAGE_SIZE = 50
const DEFAULT_PARTNERSHIP_CONTENT_PAGE_SIZE = 25

const adAccountIdSchema = z
  .string()
  .trim()
  .regex(/^act_\d+$/)
  .describe("Meta ad account id (act_<id>), owned by a Meta Business Manager.")

const instagramIntegrationIdSchema = zodBigintAsString().describe(
  "Instagram channel integration id (numeric string): its professional account is the advertiser.",
)

export const listPartnershipContentRequest = z.object({
  integrationId: instagramIntegrationIdSchema,
  adAccountId: adAccountIdSchema,
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PARTNERSHIP_CONTENT_PAGE_SIZE)
    .default(DEFAULT_PARTNERSHIP_CONTENT_PAGE_SIZE)
    .describe("Page size, 1 to 50."),
  after: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("`nextCursor` of the previous page."),
})

const partnershipContentResource = z.object({
  contentId: z
    .string()
    .describe("Meta's id of the post; pass it to `ads.createPartnershipAd`."),
  permalink: z.string().optional(),
  caption: z.string().optional(),
  mediaType: z.string().optional(),
  createdAt: z.string().optional().describe("Post date, `YYYY-MM-DD`."),
  author: z
    .object({
      displayName: z.string().optional(),
      igUserId: z.string().optional(),
    })
    .optional(),
  adUsage: z.string().optional(),
  isAdReady: z
    .boolean()
    .describe("Whether Meta accepts the post in an ad (`AD_READY`)."),
  permissionStatus: z.string().optional(),
  eligibilityErrors: z.array(
    z.object({
      code: z.string().optional(),
      message: z.string().optional(),
      severity: z.string().optional(),
    }),
  ),
})

export const listPartnershipContentResponse = z.object({
  data: z.array(partnershipContentResource),
  nextCursor: z.string().nullable(),
})

export const createPartnershipAdRequest = z.object({
  integrationId: instagramIntegrationIdSchema,
  adAccountId: adAccountIdSchema,
  name: z.string().trim().min(1).max(120).describe("Campaign and ad name."),
  contentId: z
    .string()
    .trim()
    .min(1)
    .describe("`contentId` of a post from `ads.listPartnershipContent`."),
  campaign: messagingAdCampaignSchema.describe("Campaign-level settings."),
  adSet: messagingAdSetSchema.describe("Ad set-level settings."),
})

/** The private twins address a workspace by id in the input. */
export const listPartnershipContentPrivateRequest =
  listPartnershipContentRequest.extend({ workspaceId: zodBigintAsString() })

/**
 * The dialog's twin also carries the draft's idempotency key (unique per
 * workspace): a resend of the same request after a reconnect returns that ad,
 * and a failed creation is resumed. The public route has none of its own: its
 * callers use the standard `Idempotency-Key` header.
 */
export const createPartnershipAdPrivateRequest =
  createPartnershipAdRequest.extend({
    workspaceId: zodBigintAsString(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  })
