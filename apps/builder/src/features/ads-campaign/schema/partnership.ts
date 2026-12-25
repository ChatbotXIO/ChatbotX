import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  adSetTimesIssue,
  hasOrderedAdSetTimes,
  messagingAdCampaignSchema,
  messagingAdSetFields,
} from "./wizard"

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

const MAX_PARTNERSHIP_LOOKUP_ITEMS = 50

const INSTAGRAM_HOSTS = new Set(["instagram.com", "www.instagram.com"])
const INSTAGRAM_POST_PATH = /^\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/[\w-]+\/?$/

/** An Instagram post address, e.g. `https://www.instagram.com/p/AbC123/` or `/reel/...`. */
export const isInstagramPostUrl = (value: string): boolean => {
  try {
    const url = new URL(value)
    return (
      url.protocol === "https:" &&
      INSTAGRAM_HOSTS.has(url.hostname) &&
      INSTAGRAM_POST_PATH.test(url.pathname)
    )
  } catch {
    return false
  }
}

const instagramPostUrlSchema = z
  .string()
  .trim()
  .refine(isInstagramPostUrl, "Not an Instagram post link.")

export const listPartnershipContentRequest = z
  .object({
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
    permalinks: z
      .array(instagramPostUrlSchema)
      .min(1)
      .max(MAX_PARTNERSHIP_LOOKUP_ITEMS)
      .optional()
      .describe(
        "Direct lookup by Instagram post link (up to 50), e.g. `https://www.instagram.com/p/AbC123/`. Returns just those posts with their `isAdReady`. Not together with `adCodes` or `after`.",
      ),
    adCodes: z
      .array(z.string().trim().min(1))
      .min(1)
      .max(MAX_PARTNERSHIP_LOOKUP_ITEMS)
      .optional()
      .describe(
        "Direct lookup by partnership ad code (up to 50) that the creator shared. Returns just those posts. Not together with `permalinks` or `after`.",
      ),
  })
  .refine((request) => !(request.permalinks && request.adCodes), {
    path: ["adCodes"],
    message: "Look up by permalinks or by adCodes, not both.",
  })
  .refine(
    (request) => !((request.permalinks || request.adCodes) && request.after),
    {
      path: ["after"],
      message: "A lookup by permalinks or adCodes has no pages.",
    },
  )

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

/**
 * The budget is either `dailyBudgetAmount` (what a person types, in the ad
 * account's currency) or `dailyBudgetMinorUnits` (Meta's smallest unit); the
 * amount wins when both are sent. The conversion is the service's, because only
 * it knows the account's currency.
 */
const partnershipAdSetSchema = z
  .object({
    ...messagingAdSetFields,
    dailyBudgetMinorUnits: messagingAdSetFields.dailyBudgetMinorUnits
      .optional()
      .describe(
        "Daily budget in the ad account's currency minor units (cents; VND has none: 50000 is 50,000 VND). Ignored when `dailyBudgetAmount` is sent.",
      ),
    dailyBudgetAmount: z
      .string()
      .trim()
      .regex(/^\d+(?:\.\d+)?$/, "Use digits with an optional decimal point.")
      .optional()
      .describe(
        'Daily budget as a person writes it, in the ad account\'s currency: `"50000"` for 50,000 VND, `"10.5"` for 10.50 USD. Preferred over `dailyBudgetMinorUnits`; wins when both are sent.',
      ),
  })
  .refine(
    (a) =>
      a.dailyBudgetAmount !== undefined ||
      a.dailyBudgetMinorUnits !== undefined,
    {
      path: ["dailyBudgetAmount"],
      message: "Send dailyBudgetAmount or dailyBudgetMinorUnits.",
    },
  )
  .refine(hasOrderedAdSetTimes, adSetTimesIssue)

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
  adSet: partnershipAdSetSchema.describe("Ad set-level settings."),
})

/** The private twins address a workspace by id in the input. */
export const listPartnershipContentPrivateRequest =
  listPartnershipContentRequest.and(
    z.object({ workspaceId: zodBigintAsString() }),
  )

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
