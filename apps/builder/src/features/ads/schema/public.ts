import { startRetargetAudienceSyncShape } from "@chatbotx.io/business"
import {
  MAX_FUNNEL_INTEGRATION_IDS,
  splitCommaList,
} from "@chatbotx.io/business/ads-conversion/channel-fields"
import {
  adsConversionExportSegments,
  adsConversionRuleAnyTriggerSchema,
  adsConversionRuleResource,
  batchCreateAdsConversionRulesInput,
  batchRuleDefinition,
  testAdsConversionRuleInput,
} from "@chatbotx.io/business/ads-conversion/schema"
import { destinationKeySchema } from "@chatbotx.io/business/conversions/destination-key"
import { conversionDestinationRefSchema } from "@chatbotx.io/business/conversions/schema"
import {
  adsConversionCapiStatusSchema,
  adsConversionChannelSchema,
  adsConversionEventSourceSchema,
  adsConversionEventTypeSchema,
  adsConversionRuleAudienceSchema,
  adsConversionRuleFrequencySchema,
  adsConversionRuleValueSourceSchema,
  contactReferralEventProviderSchema,
} from "@chatbotx.io/database/schema"
import {
  facebookAdAccountSchema,
  facebookCustomAudienceSchema,
} from "@chatbotx.io/integration-facebook-ads"
import { zodBigintAsString, zodBigintIdAsString } from "@chatbotx.io/utils"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import { z } from "zod"
import { withPublicPaging } from "@/lib/public-api/list"
import {
  createAdsConversionRuleRequest,
  toggleAdsConversionRuleRequest,
  updateAdsConversionRuleRequest,
} from "./conversion-rule"

// ─────────────────────────────────────────────────────────────────────────
// Conversion rules — request/response schemas rebuilt for the public
// surface. `workspaceId` never comes from input on the token path; it is
// always injected from `context.workspace.id` in the handler.
// ─────────────────────────────────────────────────────────────────────────

const destinationKeyField = destinationKeySchema.describe(
  "The destination (a Facebook Page, Instagram account or WhatsApp number) by its `destinationKey` from `conversionDestinations.list`. Use it instead of `channel` and the integration id.",
)

const destinationColumnKeys = [
  "channel",
  "integrationWhatsappId",
  "integrationFacebookAdsId",
  "integrationMessengerId",
  "integrationInstagramId",
] as const

/** `destinationKey` already says which channel and integration: sending them too is ambiguous. */
const destinationKeyExcludesColumns = (
  rule: Partial<Record<(typeof destinationColumnKeys)[number], unknown>> & {
    destinationKey?: string
  },
) =>
  rule.destinationKey === undefined ||
  destinationColumnKeys.every((key) => rule[key] === undefined)

const destinationKeyConflict = {
  message:
    "Send destinationKey instead of channel and the integration ids, not together with them.",
  path: ["destinationKey"],
}

export const createAdsConversionRulePublicRequest =
  createAdsConversionRuleRequest
    .extend({
      valueSource: adsConversionRuleValueSourceSchema
        .optional()
        .describe(
          "Where the conversion value comes from: `none`, a `fixed` value, or `orderTotal`. A fixed value requires `value` and `currency`; orderTotal takes both from the order and must omit them.",
        ),
      currency: batchRuleDefinition.shape.currency.describe(
        "ISO 4217 currency such as USD; required only with valueSource fixed. Omit it for none or orderTotal; an order-total rule uses the order's currency.",
      ),
      channel: adsConversionChannelSchema
        .optional()
        .describe(
          "Channel this rule applies to, sent with the integration id of that channel. Omit it when you send `destinationKey`; one of the two is required.",
        ),
      destinationKey: destinationKeyField.optional(),
    })
    .refine(destinationKeyExcludesColumns, destinationKeyConflict)

export const updateAdsConversionRulePublicRequest =
  updateAdsConversionRuleRequest
    .omit({ id: true })
    .extend({
      destinationKey: destinationKeyField.optional(),
      valueSource: adsConversionRuleValueSourceSchema
        .optional()
        .describe(
          "Where the conversion value comes from: `none`, a `fixed` value, or `orderTotal`. Switching away from fixed clears stored value and currency; orderTotal takes both from the order.",
        ),
      currency: batchRuleDefinition.shape.currency.describe(
        "ISO 4217 currency such as USD; required only with valueSource fixed. Omit it for none or orderTotal.",
      ),
    })
    .refine(destinationKeyExcludesColumns, destinationKeyConflict)

// Back-compat for the deprecated `ads.toggleRuleStatus` alias — use
// `ads.updateRule` with just `enabled` instead.
export const toggleAdsConversionRulePublicRequest =
  toggleAdsConversionRuleRequest.omit({ id: true })

// `adsConversionRuleResource` includes `workspaceId` (it's a straight
// `createSelectSchema` off the table) — stripped here so no public response
// leaks it (`public-spec-operations.test.ts`'s workspaceId leak guard).
const adsConversionRulePublicResource = adsConversionRuleResource.omit({
  workspaceId: true,
})

/** A rule as the list returns it: with the destination it reports to, named. */
export const adsConversionRuleListResource =
  adsConversionRulePublicResource.extend({
    destination: conversionDestinationRefSchema
      .nullable()
      .describe(
        "The Page, Instagram account or WhatsApp number the rule reports to (its `destinationKey` from `conversionDestinations.list`, what it is, and its name); null for a rule with no destination.",
      ),
  })

/** What a saved rule duplicates; a warning never blocks the save. */
const duplicateWarningSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("sameRule"),
    ruleId: zodBigintAsString().describe(
      "Another rule of this destination that fires on the same thing for the same event (`ads.getRule`): every conversion would be sent twice.",
    ),
  }),
  z.object({
    kind: z.literal("triggerAction"),
    triggerId: zodBigintAsString().describe(
      "An active trigger that already sends this event with a Meta CAPI action (`triggers.get`).",
    ),
    triggerName: z.string(),
  }),
])

/** A rule with the duplicates it has right now; read back by get, create, update and toggle (not by the list). */
export const adsConversionRuleWithWarningsResource =
  adsConversionRulePublicResource.extend({
    duplicateWarnings: z
      .array(duplicateWarningSchema)
      .describe(
        "Rules or trigger actions that already report the same event, so you can remove one. Empty when there is none.",
      ),
  })

export const adsConversionRuleIdParams = z.object({
  id: zodBigintIdAsString().describe(
    "Ads conversion rule id. Get it from `ads.listRules`.",
  ),
})

export const batchCreateAdsConversionRulesPublicRequest =
  batchCreateAdsConversionRulesInput.omit({ workspaceId: true }).extend({
    rule: batchRuleDefinition.describe(
      "The rule to create on each destination: its event, trigger and value. The destination supplies the channel and integration.",
    ),
  })

export const batchCreateAdsConversionRulesPublicResponse = z.object({
  results: z
    .array(
      z.object({
        destinationKey: z
          .string()
          .describe("The destination this result is about."),
        status: z
          .enum(["created", "alreadyExists", "wouldCreate", "rejected"])
          .describe(
            "`created` made a new rule, `alreadyExists` found an equivalent one (nothing was created, so a retry is safe), `wouldCreate` is the answer of a `dryRun` for a destination that would get a rule, `rejected` carries `error`.",
          ),
        ruleId: zodBigintAsString()
          .optional()
          .describe(
            "The new rule, or the equivalent rule already there (`ads.getRule`).",
          ),
        error: z
          .object({ code: z.string(), message: z.string() })
          .optional()
          .describe(
            "Why a rejected destination was skipped, e.g. `destinationNotFound` or `destinationNotConnected`.",
          ),
      }),
    )
    .describe("One result per destination, in the order of `destinationKeys`."),
})

export const suggestAdsConversionRulesPublicRequest = z.object({
  destinationKey: destinationKeyField,
})

export const suggestAdsConversionRulesPublicResponse = z.object({
  data: z
    .array(
      z.object({
        eventType: adsConversionEventTypeSchema,
        trigger: adsConversionRuleAnyTriggerSchema,
        valueSource: adsConversionRuleValueSourceSchema,
        value: z.string().nullable(),
        currency: z.string().nullable(),
        frequency: adsConversionRuleFrequencySchema,
        audience: adsConversionRuleAudienceSchema.describe(
          "Who the suggested rule sends for.",
        ),
        usedByCount: z
          .number()
          .int()
          .describe(
            "How many of your other destinations already use this rule; 0 for a starter suggestion.",
          ),
        origin: z
          .enum(["workspace", "starter"])
          .describe(
            "`workspace` copies a rule your other destinations use, `starter` is a ready-made rule for a workspace that has none.",
          ),
      }),
    )
    .describe(
      "Up to 10 rules, the most used first, without what this destination already has. Apply one with `ads.batchCreateRules`.",
    ),
})

export const testAdsConversionRulePublicRequest =
  testAdsConversionRuleInput.omit({ workspaceId: true, id: true })

export const testAdsConversionRulePublicResponse = z.object({
  success: z.literal(true),
  contactId: zodBigintAsString()
    .nullable()
    .describe(
      "The contact the sample was attributed to (`contacts.get`), never a messaging id.",
    ),
})

export const listAdsConversionRulesPublicRequest = withPublicPaging(
  z.object({
    channel: adsConversionChannelSchema
      .optional()
      .describe("Restrict to rules on this channel."),
  }),
)

// ─────────────────────────────────────────────────────────────────────────
// Funnel / CAPI delivery / export — `getCtwaFunnelInput` and the export
// input schemas in `@chatbotx.io/business/ads-conversion/schema` are
// `ZodEffects` (wrapped in `.refine()`), not plain `ZodObject`s, so they
// cannot be `.omit()`-ed. Rebuilt here from their underlying shape, minus
// `workspaceId`, with the same `since <= until` ordering re-applied plus an
// additional public-only range cap (see `MAX_ADS_ANALYTICS_RANGE_DAYS`,
// `@chatbotx.io/business/ads-analytics/date-range`) — an unbounded external range would
// fan out into a per-day funnel/Graph aggregation with no dashboard-side
// clamp to protect it.
// ─────────────────────────────────────────────────────────────────────────

const MAX_ADS_PUBLIC_RANGE_DAYS = 366
const MS_PER_DAY = 24 * 60 * 60 * 1000

const dateRangeShape = z.object({
  since: z.coerce
    .date()
    .describe("ISO 8601 start of the date range (inclusive)."),
  until: z.coerce
    .date()
    .describe("ISO 8601 end of the date range (inclusive)."),
})

// Mirrors `withOrderedDateRange` in
// `@chatbotx.io/business/ads-conversion/schema` — constrained to a concrete
// base shape (not a fully generic `z.ZodRawShape`) so the refine callback
// below can see `since`/`until` at all; a bare generic loses those fields to
// the mapped-type projection zod v4 produces for an arbitrary shape.
const withPublicDateRange = <Schema extends typeof dateRangeShape>(
  schema: Schema,
) =>
  schema
    .refine((input) => input.since.getTime() <= input.until.getTime(), {
      message: "since must be before or equal to until",
      path: ["until"],
    })
    .refine(
      (input) =>
        // `until` is the last millisecond of the last day (and a DST day is 23 or 25 hours), so round to whole days.
        Math.round(
          (input.until.getTime() - input.since.getTime()) / MS_PER_DAY,
        ) <= MAX_ADS_PUBLIC_RANGE_DAYS,
      {
        message: `Range cannot exceed ${MAX_ADS_PUBLIC_RANGE_DAYS} days`,
        path: ["until"],
      },
    )

/**
 * Several integrations of the one `channel` (comma-separated in a query
 * string, or an array from MCP clients). Totals aggregate exactly those; it
 * takes precedence over the single integration id of the same channel and
 * needs `channel` so a list can never span channels.
 */
const integrationIdsField = z
  .preprocess(
    splitCommaList,
    z
      .array(zodBigintAsString())
      .min(1)
      .max(MAX_FUNNEL_INTEGRATION_IDS)
      .optional(),
  )
  .describe(
    "Restrict to these integrations of `channel` (comma-separated ids; at most 200). Takes precedence over the single integration id. Requires `channel`.",
  )

const requiresChannelForIntegrationIds = (input: {
  channel?: string
  integrationIds?: string[]
}): boolean => !input.integrationIds?.length || Boolean(input.channel)

const ctwaFunnelPublicShape = dateRangeShape.extend({
  integrationIds: integrationIdsField,
  integrationWhatsappId: zodBigintAsString()
    .optional()
    .describe("Restrict to this WhatsApp integration."),
  channel: adsConversionChannelSchema
    .optional()
    .describe("Restrict to this channel."),
  integrationMessengerId: zodBigintAsString()
    .optional()
    .describe("Restrict to this Messenger integration."),
  integrationInstagramId: zodBigintAsString()
    .optional()
    .describe("Restrict to this Instagram integration."),
  allChannels: z
    .boolean()
    .optional()
    .describe(
      "Aggregate across every channel instead of one. Mutually exclusive with channel/integration filters.",
    ),
  timezone: z
    .string()
    .optional()
    .describe("IANA timezone used to bucket results."),
})

// Shared by the funnel and export public requests so the two endpoints
// cannot silently disagree on the same input contract (see the export
// refine below): `allChannels` is exclusive with `channel` and every
// integration id, and at most one integration id may be given at once — a
// caller combining, say, `integrationWhatsappId` and
// `integrationMessengerId` would otherwise build an unsatisfiable
// conjunction downstream and silently get zero rows back instead of a 422.
const countIntegrationIds = (input: {
  integrationWhatsappId?: string
  integrationMessengerId?: string
  integrationInstagramId?: string
}): number =>
  [
    input.integrationWhatsappId,
    input.integrationMessengerId,
    input.integrationInstagramId,
  ].filter((id) => id !== undefined).length

export const getCtwaFunnelPublicRequest = withPublicDateRange(
  ctwaFunnelPublicShape,
)
  .refine(
    (input) =>
      !(
        input.allChannels &&
        (input.channel ||
          input.integrationWhatsappId ||
          input.integrationMessengerId ||
          input.integrationInstagramId ||
          input.integrationIds?.length)
      ),
    {
      message:
        "allChannels cannot be combined with channel or an integration id",
      path: ["allChannels"],
    },
  )
  .refine(requiresChannelForIntegrationIds, {
    message: "integrationIds requires channel",
    path: ["integrationIds"],
  })
  .refine((input) => countIntegrationIds(input) <= 1, {
    message:
      "Only one of integrationWhatsappId, integrationMessengerId, integrationInstagramId may be provided",
    path: ["integrationWhatsappId"],
  })

const adsConversionExportPublicShape = dateRangeShape.extend({
  segment: adsConversionExportSegments.describe(
    "Conversion funnel stage to export rows for.",
  ),
  adId: z
    .string()
    .trim()
    .min(1)
    .nullable()
    .optional()
    .describe("Restrict to this ad id."),
  integrationWhatsappId: zodBigintAsString()
    .optional()
    .describe("Restrict to this WhatsApp integration."),
  channel: adsConversionChannelSchema
    .optional()
    .describe("Restrict to this channel."),
  integrationMessengerId: zodBigintAsString()
    .optional()
    .describe("Restrict to this Messenger integration."),
  integrationInstagramId: zodBigintAsString()
    .optional()
    .describe("Restrict to this Instagram integration."),
  allChannels: z
    .boolean()
    .optional()
    .describe(
      "Aggregate across every channel instead of one. Mutually exclusive with channel/integration filters.",
    ),
  afterId: zodBigintAsString()
    .optional()
    .describe(
      "Cursor: id of the last row from the previous page. Omit for the first page.",
    ),
  limit: z
    .number()
    .int()
    .positive()
    .max(1000)
    .default(500)
    .describe("Maximum rows to return, up to 1000."),
})

export const listAdsConversionExportRowsPublicRequest = withPublicDateRange(
  adsConversionExportPublicShape,
)
  .refine(
    (input) =>
      !(
        input.allChannels &&
        (input.channel ||
          input.integrationWhatsappId ||
          input.integrationMessengerId ||
          input.integrationInstagramId)
      ),
    {
      message:
        "allChannels cannot be combined with channel or an integration id",
      path: ["allChannels"],
    },
  )
  .refine((input) => countIntegrationIds(input) <= 1, {
    message:
      "Only one of integrationWhatsappId, integrationMessengerId, integrationInstagramId may be provided",
    path: ["integrationWhatsappId"],
  })

const adsConversionExportRowPublicResource = z.object({
  id: z.string(),
  contactId: z.string(),
  contactName: z.string().nullable(),
  phoneNumber: z.string().nullable(),
  email: z.string().nullable(),
  adId: z.string().nullable(),
  occurredAt: z.date(),
  channel: z.string().optional(),
})

export const listAdsConversionExportRowsPublicResponse = z.object({
  data: z.array(adsConversionExportRowPublicResource),
  nextAfterId: z.string().nullable(),
})

// ─────────────────────────────────────────────────────────────────────────
// Ad accounts
// ─────────────────────────────────────────────────────────────────────────

export const listChannelAdAccountsPublicRequestParams = z.object({
  channel: adsEligibleChannelTypes.describe(
    "Channel to list connected ad accounts for.",
  ),
})

export const listReferralAdsPublicRequest = z.object({
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe("Match the ad id or its headline (case-insensitive)."),
  provider: contactReferralEventProviderSchema
    .optional()
    .describe(
      "Only ads clicked through this ad platform (`meta` or `google`; the values of `adProviders`). Omit it for all platforms.",
    ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("Maximum number of ads to return."),
})

export const listReferralAdsPublicResponse = z.object({
  data: z.array(
    z.object({
      id: z
        .string()
        .describe(
          "Ad id. Use it as a value of a `clickedAd` contact filter condition.",
        ),
      title: z
        .string()
        .nullable()
        .describe("The ad's latest headline, when the channel carried one."),
      provider: contactReferralEventProviderSchema
        .nullable()
        .describe(
          "The ad platform of the ad's latest click that named one (`meta` or `google`), or null when none did. Use it as an `adProviders` value to filter by platform. With `provider` set in the request, every row carries that platform.",
        ),
    }),
  ),
})

export const listChannelAdAccountsPublicRequest = z.object({
  integrationIds: integrationIdsField.describe(
    "Restrict to these integrations' own connections (comma-separated ids; at most 200). Takes precedence over `integrationId`; the channel is the `{channel}` path segment.",
  ),
  integrationId: zodBigintAsString()
    .optional()
    .describe(
      "Restrict to this integration's own connection instead of the workspace-wide fallback.",
    ),
})

export const listChannelAdAccountsPublicResponse = z.object({
  data: z.array(facebookAdAccountSchema),
})

// ─────────────────────────────────────────────────────────────────────────
// Funnel / timeseries / CAPI response shapes
// ─────────────────────────────────────────────────────────────────────────

const ctwaFunnelAdRowPublicResource = z.object({
  adId: z.string().nullable(),
  adName: z.string().nullable().optional(),
  conversations: z.number(),
  leads: z.number(),
  purchases: z.number(),
  revenue: z.number(),
  channels: z.array(z.string()).optional(),
})

export const ctwaFunnelPublicResponse = z.object({
  totals: z.object({
    conversations: z.number(),
    leads: z.number(),
    purchases: z.number(),
    revenue: z.number(),
  }),
  perAd: z.array(ctwaFunnelAdRowPublicResource),
})

const ctwaFunnelTimeseriesRowPublicResource = z.object({
  date: z.string(),
  adId: z.string().nullable(),
  conversations: z.number(),
  leads: z.number(),
  purchases: z.number(),
})

export const ctwaFunnelTimeseriesPublicResponse = z.object({
  data: z.array(ctwaFunnelTimeseriesRowPublicResource),
})

export const capiDeliverySummaryPublicResponse = z.object({
  sent: z.number(),
  pending: z.number(),
  failed: z.number(),
  skippedNoScope: z.number(),
  skippedRegion: z.number(),
})

// ─────────────────────────────────────────────────────────────────────────
// Merged analytics (funnel + Meta spend/ROAS/CPM) — a SEPARATE cost surface
// from `/v1/ads/funnel` above: funnel is DB-only and free, these endpoints
// additionally fan out to Meta Graph for spend and require a connected ads
// account. No local day cap: `adsAnalyticsService`'s `parseAnalyticsDateRange`
// clamps to `MAX_ADS_ANALYTICS_RANGE_DAYS` (366) for both callers.
// ─────────────────────────────────────────────────────────────────────────

export const adsAnalyticsPublicRequest = z
  .object({
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("Start date (YYYY-MM-DD, inclusive)."),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("End date (YYYY-MM-DD, inclusive)."),
    tz: z.string().optional().describe("IANA timezone used to bucket results."),
    adAccountId: z
      .string()
      .regex(/^act_\d+$/)
      .optional()
      .describe(
        "Restrict to this Meta ad account id (act_<id>). Get it from `ads.listChannelAdAccounts`.",
      ),
    // `adsEligibleChannelTypes` here (not `adsConversionChannelSchema`): the
    // spend fan-out resolves messaging-ads connections, which `facebook` has
    // none of.
    channel: adsEligibleChannelTypes
      .optional()
      .describe("Restrict to this channel."),
    integrationIds: integrationIdsField,
    integrationWhatsappId: zodBigintAsString()
      .optional()
      .describe("Restrict to this WhatsApp integration."),
    integrationMessengerId: zodBigintAsString()
      .optional()
      .describe("Restrict to this Messenger integration."),
    integrationInstagramId: zodBigintAsString()
      .optional()
      .describe("Restrict to this Instagram integration."),
    allChannels: z
      .boolean()
      .optional()
      .describe(
        "Aggregate across every channel instead of one. Mutually exclusive with channel/integration filters.",
      ),
  })
  .refine(
    (input) =>
      !(
        input.allChannels &&
        (input.channel ||
          input.integrationWhatsappId ||
          input.integrationMessengerId ||
          input.integrationInstagramId ||
          input.integrationIds?.length)
      ),
    {
      message:
        "allChannels cannot be combined with channel or an integration id",
      path: ["allChannels"],
    },
  )
  .refine(requiresChannelForIntegrationIds, {
    message: "integrationIds requires channel",
    path: ["integrationIds"],
  })
  .refine((input) => countIntegrationIds(input) <= 1, {
    message:
      "Only one of integrationWhatsappId, integrationMessengerId, integrationInstagramId may be provided",
    path: ["integrationWhatsappId"],
  })

const adsAnalyticsRowPublicResource = z.object({
  adId: z.string().nullable(),
  adName: z.string().nullable().optional(),
  conversations: z.number(),
  leads: z.number(),
  purchases: z.number(),
  revenue: z.number(),
  channels: z.array(z.string()).optional(),
  spend: z.number().nullable(),
  costPerLead: z.number().nullable(),
  costPerPurchase: z.number().nullable(),
  roas: z.number().nullable(),
  impressions: z.number().nullable(),
  clicks: z.number().nullable(),
  cpc: z.number().nullable(),
  ctr: z.number().nullable(),
  cpm: z.number().nullable(),
  costPerConversation: z.number().nullable(),
})

export const adsAnalyticsOverviewPublicResponse = z.object({
  totals: z.object({
    conversations: z.number(),
    leads: z.number(),
    purchases: z.number(),
    revenue: z.number(),
    spend: z.number(),
    costPerLead: z.number().nullable(),
    costPerPurchase: z.number().nullable(),
    roas: z.number().nullable(),
    impressions: z.number(),
    clicks: z.number(),
    cpc: z.number().nullable(),
    ctr: z.number().nullable(),
    cpm: z.number().nullable(),
    costPerConversation: z.number().nullable(),
  }),
  perAd: z.array(adsAnalyticsRowPublicResource),
  spendCurrency: z.string().nullable(),
})

const adsAnalyticsTimeseriesRowPublicResource = z.object({
  date: z.string(),
  conversations: z.number(),
  leads: z.number(),
  purchases: z.number(),
  spend: z.number().nullable(),
})

export const adsAnalyticsTimeseriesPublicResponse = z.object({
  data: z.array(adsAnalyticsTimeseriesRowPublicResource),
})

// ─────────────────────────────────────────────────────────────────────────
// Single conversion-event read
// ─────────────────────────────────────────────────────────────────────────

export const adsConversionEventIdParams = z.object({
  id: zodBigintAsString().describe(
    "Ads conversion event id. Get it from `ads.listConversionExportRows`.",
  ),
})

// `workspaceId` omitted — the leak sweep in public-spec-operations.test.ts
// has no exception list entry for `ads.*`. `updateCapiStatus` is
// deliberately NOT exposed here: CAPI delivery state is worker-owned
// bookkeeping and a token write would corrupt retry accounting.
export const adsConversionEventPublicResource = z.object({
  id: z.string(),
  channel: adsConversionChannelSchema,
  integrationWhatsappId: z.string().nullable(),
  integrationMessengerId: z.string().nullable(),
  integrationInstagramId: z.string().nullable(),
  wabaId: z.string().nullable(),
  source: adsConversionEventSourceSchema,
  eventType: adsConversionEventTypeSchema,
  ctwaClid: z
    .string()
    .nullable()
    .describe(
      "The Meta click id. Available for about 8 days after the event; `null` after that.",
    ),
  adId: z.string().nullable(),
  contactInboxId: z.string().nullable(),
  currency: z.string().nullable(),
  value: z.string().nullable(),
  orderId: z.string().nullable(),
  contents: z
    .array(
      z.object({
        id: z.string(),
        quantity: z.number(),
        itemPrice: z.number(),
      }),
    )
    .nullable(),
  occurredAt: z.date(),
  sourceEventId: z.string(),
  // `sending` (the worker's send lease) is reported as `pending`.
  capiStatus: adsConversionCapiStatusSchema.exclude(["sending"]),
  capiSentAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
})

// ─────────────────────────────────────────────────────────────────────────
// Custom audiences — makes `startRetargetAudienceSync`'s `customAudienceId`
// discoverable instead of forcing a new audience on every call.
// ─────────────────────────────────────────────────────────────────────────

export const listCustomAudiencesPublicRequest = z.object({
  adAccountId: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Meta ad account id (act_<id>). Get it from `ads.listChannelAdAccounts`.",
    ),
})

export const listCustomAudiencesPublicResponse = z.object({
  data: z.array(facebookCustomAudienceSchema),
})

// ─────────────────────────────────────────────────────────────────────────
// Retarget-audience sync
// ─────────────────────────────────────────────────────────────────────────

export const startRetargetAudienceSyncPublicRequest =
  startRetargetAudienceSyncShape
    .omit({ workspaceId: true })
    .refine((input) => input.audienceName || input.customAudienceId, {
      message: "Either audienceName or customAudienceId is required",
      path: ["audienceName"],
    })

export const startRetargetAudienceSyncPublicResponse = z.object({
  customAudienceId: z.string(),
  enqueued: z.literal(true),
})
