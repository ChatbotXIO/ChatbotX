import { orderSources } from "@chatbotx.io/database/partials"
import {
  adsConversionCapiStatusSchema,
  adsConversionChannelSchema,
  adsConversionContactInfoFieldValues,
  adsConversionEventTypeSchema,
  adsConversionOrderStatusSchema,
  adsConversionRuleAudienceSchema,
  adsConversionRuleFrequencySchema,
  adsConversionRuleModel,
  adsConversionRuleValueSourceSchema,
  createSelectSchema,
} from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { CONTACT_IDENTIFIER_MAX_LENGTH } from "@chatbotx.io/utils/conversation"
import {
  metaCapiCurrencySchema,
  metaCapiTestEventCodeSchema,
  metaCapiValueSchema,
} from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import { destinationKeySchema } from "../conversions/destination-key"
import { MAX_FUNNEL_INTEGRATION_IDS } from "./channel-fields"

export type { AdsConversionEventType } from "@chatbotx.io/database/schema"

const nonEmptyStringArray = z.array(z.string().trim().min(1)).min(1)

export const adsConversionRuleTriggerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z
      .literal("templateSent")
      .describe(
        "Fires when a message template is sent; requires `templateIds`.",
      ),
    templateIds: nonEmptyStringArray.describe(
      "Template ids that trigger this rule when sent.",
    ),
  }),
  z.object({
    type: z
      .literal("tagApplied")
      .describe(
        "Fires when a tag is applied to the contact; requires `tagIds`.",
      ),
    tagIds: nonEmptyStringArray.describe(
      "Tag ids that trigger this rule when applied.",
    ),
  }),
  z.object({
    type: z
      .literal("keywordMatched")
      .describe(
        "Fires when a keyword automation matches; requires `automatedResponseIds`.",
      ),
    automatedResponseIds: nonEmptyStringArray.describe(
      "Keyword automation ids that trigger this rule when matched.",
    ),
  }),
  z.object({
    type: z
      .literal("contactReplied")
      .describe("Fires when the contact replies; requires `firstReplyOnly`."),
    firstReplyOnly: z
      .boolean()
      .describe("Only trigger on the contact's first reply, not every reply."),
  }),
])
/**
 * Every trigger a rule can have. The four occurrence triggers above are
 * evaluated from the events they listen to; `orderStatus` and
 * `contactInfoProvided` have their own evaluators (not in `triggerHandlers`)
 * because their inputs differ from `EvaluateConversionTriggerOccurrence`.
 */
export const adsConversionRuleAnyTriggerSchema = z.discriminatedUnion("type", [
  ...adsConversionRuleTriggerSchema.options,
  z.object({
    type: z.literal("orderStatus"),
    statuses: z
      .array(adsConversionOrderStatusSchema)
      .min(1)
      .describe("Order states that fire this rule."),
    sources: z
      .array(orderSources)
      .optional()
      .describe("Only orders from these sources; omit for every source."),
  }),
  z.object({
    type: z.literal("contactInfoProvided"),
    fields: z
      .array(z.enum(adsConversionContactInfoFieldValues))
      .min(1)
      .describe("Contact info types; fires when one goes from empty to set."),
  }),
])
export type AnyAdsConversionRuleTrigger = z.infer<
  typeof adsConversionRuleAnyTriggerSchema
>
export type AnyAdsConversionRuleTriggerType =
  AnyAdsConversionRuleTrigger["type"]

export type AdsConversionRuleTrigger = z.infer<
  typeof adsConversionRuleTriggerSchema
>
export type AdsConversionRuleTriggerType = AdsConversionRuleTrigger["type"]

const RULE_AUDIENCE_DESCRIPTION =
  "Who the rule sends for: `adAttributed` (only contacts who came from your ad) or `everyone` (also contacts who messaged you on their own). WhatsApp and Facebook lead rules accept only `adAttributed`."

export const adsConversionRuleResource = createSelectSchema(
  adsConversionRuleModel,
  {
    id: zodBigintAsString(),
    workspaceId: zodBigintAsString(),
    integrationWhatsappId: zodBigintAsString().nullable(),
    integrationFacebookAdsId: zodBigintAsString().nullable(),
    integrationMessengerId: zodBigintAsString().nullable(),
    integrationInstagramId: zodBigintAsString().nullable(),
    trigger: adsConversionRuleAnyTriggerSchema,
    audience: adsConversionRuleAudienceSchema.describe(
      RULE_AUDIENCE_DESCRIPTION,
    ),
    createdById: zodBigintAsString().nullable(),
    updatedById: zodBigintAsString().nullable(),
  },
)
export type AdsConversionRuleResource = z.infer<
  typeof adsConversionRuleResource
>

export const listAdsConversionRulesInput = z.object({
  workspaceId: zodBigintAsString(),
  channel: adsConversionChannelSchema
    .optional()
    .describe("Restrict to rules on this channel."),
})
export type ListAdsConversionRulesInput = z.infer<
  typeof listAdsConversionRulesInput
>

export const createAdsConversionRuleInput = z.object({
  workspaceId: zodBigintAsString(),
  channel: adsConversionChannelSchema.describe("Channel this rule applies to."),
  integrationWhatsappId: zodBigintAsString()
    .nullable()
    .optional()
    .describe("Restrict to this WhatsApp integration."),
  integrationFacebookAdsId: zodBigintAsString()
    .nullable()
    .optional()
    .describe("Restrict to this Facebook Ads integration."),
  // Messenger/Instagram FKs (Phase 2 generalization) — mirrors
  // AdsConversionRule's per-channel FK columns (Phase 1 schema).
  integrationMessengerId: zodBigintAsString()
    .nullable()
    .optional()
    .describe("Restrict to this Messenger integration."),
  integrationInstagramId: zodBigintAsString()
    .nullable()
    .optional()
    .describe("Restrict to this Instagram integration."),
  adAccountId: z
    .string()
    .trim()
    .min(1)
    .nullable()
    .optional()
    .describe("Meta ad account id (act_<id>) to report conversions to."),
  eventType: adsConversionEventTypeSchema.describe(
    "Conversion event type this rule reports.",
  ),
  trigger: adsConversionRuleAnyTriggerSchema.describe(
    "Workspace event that fires this rule.",
  ),
  valueSource: adsConversionRuleValueSourceSchema
    .optional()
    .describe(
      "Where the conversion value comes from: none, a fixed value, or the order total. Defaults to none.",
    ),
  frequency: adsConversionRuleFrequencySchema
    .optional()
    .describe(
      "How often the rule sends: `oncePerDay` (default: one conversion per chat per UTC day of the event) or `everyOccurrence` (one for every tag added, keyword matched, reply or template sent). Only for tag, keyword, reply and template rules; order and contact-info rules reject it.",
    ),
  audience: adsConversionRuleAudienceSchema
    .optional()
    .describe(
      `${RULE_AUDIENCE_DESCRIPTION} Omit it to give a new rule \`adAttributed\`, or to leave an existing rule's audience as it is.`,
    ),
  value: metaCapiValueSchema
    .nullable()
    .optional()
    .describe("Fixed value; only with valueSource fixed."),
  currency: metaCapiCurrencySchema
    .nullable()
    .optional()
    .describe(
      "ISO 4217 currency such as USD; required only with valueSource fixed. Omit it for none or orderTotal; an order-total rule uses the order's currency.",
    ),
  markAs: z
    .string()
    .trim()
    .min(1)
    .nullable()
    .optional()
    .describe("Label recorded on the conversion event for this rule."),
  enabled: z.boolean().optional().describe("Whether the rule is active."),
})
export type CreateAdsConversionRuleInput = z.infer<
  typeof createAdsConversionRuleInput
>

/**
 * Optimistic concurrency: the `updatedAt` the caller last read. When it no
 * longer matches the stored rule the write is refused (409) instead of silently
 * overwriting another editor. Optional for legacy callers.
 */
const expectedUpdatedAtSchema = z.coerce
  .date()
  .optional()
  .describe(
    "The rule's `updatedAt` you last read; a changed rule is refused with a conflict.",
  )

export const updateAdsConversionRuleInput = createAdsConversionRuleInput
  .partial()
  .extend({
    id: zodBigintAsString().describe("Ads conversion rule id."),
    workspaceId: zodBigintAsString(),
    expectedUpdatedAt: expectedUpdatedAtSchema,
  })
export type UpdateAdsConversionRuleInput = z.infer<
  typeof updateAdsConversionRuleInput
>

export const toggleAdsConversionRuleInput = z.object({
  id: zodBigintAsString(),
  workspaceId: zodBigintAsString(),
  enabled: z.boolean().describe("Whether the rule should be active."),
  expectedUpdatedAt: expectedUpdatedAtSchema,
})
export type ToggleAdsConversionRuleInput = z.infer<
  typeof toggleAdsConversionRuleInput
>

/** The most ids of one kind a trigger-label read names. */
export const MAX_RULE_TRIGGER_LABEL_IDS = 200

/** The most destinations one batch create names. */
export const MAX_BATCH_RULE_DESTINATIONS = 50

/**
 * One rule definition applied to several named destinations: everything of a
 * rule except where it lives (each destination supplies its own channel and
 * integration, and its own ad account).
 */
export const batchRuleDefinition = createAdsConversionRuleInput.omit({
  workspaceId: true,
  channel: true,
  integrationWhatsappId: true,
  integrationFacebookAdsId: true,
  integrationMessengerId: true,
  integrationInstagramId: true,
  adAccountId: true,
})
export type BatchRuleDefinition = z.infer<typeof batchRuleDefinition>

export const batchCreateAdsConversionRulesInput = z.object({
  workspaceId: zodBigintAsString(),
  rule: batchRuleDefinition,
  destinationKeys: z
    .array(destinationKeySchema)
    .min(1)
    .max(MAX_BATCH_RULE_DESTINATIONS)
    .describe(
      "Destinations to create the rule on: their `destinationKey` from `conversionDestinations.list`; one independent rule each.",
    ),
  dryRun: z
    .boolean()
    .optional()
    .describe(
      "True creates nothing: each destination answers what a real call would do (`wouldCreate`, `alreadyExists`, or why it is `rejected`).",
    ),
})
export type BatchCreateAdsConversionRulesInput = z.infer<
  typeof batchCreateAdsConversionRulesInput
>

export const suggestAdsConversionRulesInput = z.object({
  workspaceId: zodBigintAsString(),
  destinationKey: destinationKeySchema,
})
export type SuggestAdsConversionRulesInput = z.infer<
  typeof suggestAdsConversionRulesInput
>

export const suggestAdsConversionRulesBatchInput = z.object({
  workspaceId: zodBigintAsString(),
  destinationKeys: z
    .array(destinationKeySchema)
    .min(1)
    .max(MAX_BATCH_RULE_DESTINATIONS),
})
export type SuggestAdsConversionRulesBatchInput = z.infer<
  typeof suggestAdsConversionRulesBatchInput
>

export const testAdsConversionRuleInput = z.object({
  workspaceId: zodBigintAsString(),
  id: zodBigintAsString().describe("Ads conversion rule id."),
  testEventCode: metaCapiTestEventCodeSchema.describe(
    "The code Events Manager shows under Test events.",
  ),
  contact: z
    .string()
    .trim()
    .min(1)
    .max(CONTACT_IDENTIFIER_MAX_LENGTH)
    .describe(
      "The contact the test is about: `id:…`, `phone:…` or `email:…` (find it with `contacts.list`).",
    ),
})
export type TestAdsConversionRuleInput = z.infer<
  typeof testAdsConversionRuleInput
>

export const removeAdsConversionRuleInput = z.object({
  id: zodBigintAsString(),
  workspaceId: zodBigintAsString(),
})
export type RemoveAdsConversionRuleInput = z.infer<
  typeof removeAdsConversionRuleInput
>

export const automaticAdsConversionEventPayloadSchema = z.object({
  event_name: z.enum(["LeadSubmitted", "Purchase"]),
  id: z.string().trim().min(1),
  timestamp: z.union([z.number(), z.string().trim().min(1)]),
  ctwa_clid: z.string().trim().min(1),
  custom_data: z
    .object({
      currency: z.string().trim().min(1),
      value: z.union([z.number(), z.string().trim().min(1)]),
    })
    .optional(),
})
export type AutomaticAdsConversionEventPayload = z.infer<
  typeof automaticAdsConversionEventPayloadSchema
>

export const ingestAutomaticAdsConversionEventInput = z.object({
  integrationWhatsappId: zodBigintAsString(),
  wabaId: z.string().trim().min(1),
  workspaceId: zodBigintAsString(),
  payload: automaticAdsConversionEventPayloadSchema,
})
export type IngestAutomaticAdsConversionEventInput = z.infer<
  typeof ingestAutomaticAdsConversionEventInput
>

/**
 * The runtime "something happened" fact for every conversion trigger type
 * beyond `templateSent` (which keeps its own dedicated pipeline). Mirrors
 * `AdsConversionJobEvaluateConversionTrigger["data"]["occurrence"]` in
 * `@chatbotx.io/worker-config` — keep both in sync.
 */
export const evaluateConversionTriggerOccurrenceSchema = z.discriminatedUnion(
  "type",
  [
    z.object({
      type: z.literal("tagApplied"),
      tagId: z.string().trim().min(1),
    }),
    z.object({
      type: z.literal("keywordMatched"),
      automatedResponseId: z.string().trim().min(1),
    }),
    z.object({
      type: z.literal("contactReplied"),
      isFirstReply: z.boolean(),
    }),
  ],
)
export type EvaluateConversionTriggerOccurrence = z.infer<
  typeof evaluateConversionTriggerOccurrenceSchema
>

/**
 * `channel`/`integrationId` generalize the previously WhatsApp-only
 * `integrationWhatsappId` field so this shape matches
 * `AdsConversionJobEvaluateConversionTrigger`'s payload 1:1 — the worker
 * handler stays a thin pass-through (Phase 3).
 */
export const evaluateConversionTriggerInput = z.object({
  workspaceId: zodBigintAsString(),
  channel: adsConversionChannelSchema,
  integrationId: zodBigintAsString(),
  contactInboxId: zodBigintAsString(),
  occurrence: evaluateConversionTriggerOccurrenceSchema,
})
export type EvaluateConversionTriggerInput = z.infer<
  typeof evaluateConversionTriggerInput
>

/**
 * Unrefined shapes are kept separate from their refined counterparts: zod
 * rejects `.extend()` calls that overwrite a key on a schema that already
 * carries a refinement, so the ordered-range check is applied at each leaf
 * schema instead of being inherited and re-extended.
 */
const ctwaDateRangeShape = z.object({
  workspaceId: zodBigintAsString(),
  since: z.coerce.date(),
  until: z.coerce.date(),
})

const withOrderedDateRange = <Schema extends typeof ctwaDateRangeShape>(
  schema: Schema,
) =>
  schema.refine((input) => input.since.getTime() <= input.until.getTime(), {
    message: "since must be before or equal to until",
    path: ["until"],
  })

/**
 * `channel`/`integrationMessengerId`/`integrationInstagramId` are additive
 * next to `integrationWhatsappId` (Phase 2 generalization) — omitted keeps
 * every pre-Phase-1 caller's WhatsApp-only behavior unchanged.
 *
 * `allChannels` is the "All channels" Ads Analytics dashboard's dedicated
 * flag — a separate boolean rather than a fake `channel: "all"` DB value so
 * it can never leak into `AdsConversionChannel`/`adsEligibleChannelTypes`-
 * gated writer paths (contact-filter, the worker's
 * `listRetargetContactsInput`, rule/event inserts). It means "drop the
 * channel filter entirely", never achieved by omitting `channel` — omitted
 * still defaults to whatsapp (`DEFAULT_ADS_CONVERSION_CHANNEL`) everywhere
 * else. Only this analytics range schema carries it; the shared export/
 * retarget writer schemas below (`listAdsConversionExportRowsInput`,
 * `listRetargetContactsInput`) deliberately do not.
 */
const ctwaFunnelShape = ctwaDateRangeShape.extend({
  integrationWhatsappId: zodBigintAsString().optional(),
  channel: adsConversionChannelSchema.optional(),
  integrationMessengerId: zodBigintAsString().optional(),
  integrationInstagramId: zodBigintAsString().optional(),
  // Several integrations of the one `channel` (the Analytics dashboard's
  // multi-inbox selection): totals aggregate exactly those. Takes precedence
  // over the single id of that channel; requires `channel` so a list can
  // never span channels. Bounded like the dashboard's own selection cap.
  integrationIds: z
    .array(zodBigintAsString())
    .max(MAX_FUNNEL_INTEGRATION_IDS)
    .optional(),
  allChannels: z.boolean().optional(),
  // Viewer IANA timezone for day-bucketing (`getCtwaFunnelTimeseries`'s
  // repository queries) — mirrors `message-stats.repository.ts`'s
  // `AT TIME ZONE ${timezone}` pattern. Omitted defaults to "UTC" at the
  // repository layer, so every pre-migration caller (this field didn't
  // exist before) keeps its exact prior day-bucketing behavior. `getCtwaFunnel`/
  // `getCapiDeliverySummary` accept it too (shared shape) but never use it —
  // neither buckets by day, only the already timezone-anchored [since, until]
  // window matters for them.
  timezone: z.string().optional(),
})

// `allChannels` aggregates across every ads-eligible channel/integration —
// there is no single integration to scope to, so combining it with any
// integration id is a caller bug (the builder page resolves `channel ===
// "all"` into `allChannels` BEFORE ever calling `perChannelIntegrationIds`,
// so a well-behaved caller never hits this).
export const getCtwaFunnelInput = withOrderedDateRange(ctwaFunnelShape)
  .refine(
    (input) =>
      !(
        input.allChannels &&
        (input.integrationWhatsappId ||
          input.integrationMessengerId ||
          input.integrationInstagramId ||
          input.integrationIds?.length)
      ),
    {
      message: "allChannels cannot be combined with an integration id",
      path: ["allChannels"],
    },
  )
  .refine((input) => !input.integrationIds?.length || input.channel, {
    message: "integrationIds requires a channel",
    path: ["integrationIds"],
  })
export type GetCtwaFunnelInput = z.input<typeof getCtwaFunnelInput>

export const adsConversionExportSegments = z.enum([
  "conversations",
  "leads",
  "purchases",
])
export type AdsConversionExportSegment = z.infer<
  typeof adsConversionExportSegments
>

const adsConversionRowsShape = ctwaDateRangeShape.extend({
  segment: adsConversionExportSegments,
  adId: z.string().trim().min(1).nullable().optional(),
  integrationWhatsappId: zodBigintAsString().optional(),
  channel: adsConversionChannelSchema.optional(),
  integrationMessengerId: zodBigintAsString().optional(),
  integrationInstagramId: zodBigintAsString().optional(),
  afterId: zodBigintAsString().optional(),
})

/** CSV export reads larger pages than the audience sync, hence the two limits. */
export const listAdsConversionExportRowsInput = withOrderedDateRange(
  adsConversionRowsShape.extend({
    limit: z.number().int().positive().max(1000),
  }),
)
export type ListAdsConversionExportRowsInput = z.input<
  typeof listAdsConversionExportRowsInput
>

/**
 * Where one retarget run reads its pages from. The two sources page by different
 * cursors (event id, contact id), so a run resolves it once
 * (`resolveRetargetSource`) and passes it with every page.
 */
export const retargetSourceSchema = z.enum(["summary", "workingTable"])
export type RetargetSource = z.infer<typeof retargetSourceSchema>

export const listRetargetContactsInput = withOrderedDateRange(
  adsConversionRowsShape.extend({
    limit: z.number().int().positive().max(500),
    source: retargetSourceSchema,
  }),
)
export type ListRetargetContactsInput = z.input<
  typeof listRetargetContactsInput
>

/**
 * Analytics-only "All channels" export — a SEPARATE shape from
 * `adsConversionRowsShape`/`listAdsConversionExportRowsInput`, not an
 * `allChannels` field bolted onto it: that shared shape backs BOTH the
 * legacy channel-scoped export AND the worker's retarget audience sync
 * (`listRetargetContactsInput`), and `channel`/integration ids there keep
 * their "omitted = whatsapp" writer-path default. This shape carries no
 * channel/integration fields at all — aggregating across every channel has
 * no single channel or integration to scope to — so there is nothing to
 * default and nothing for a zod refinement to reject.
 */
const allChannelAdsExportRowsShape = ctwaDateRangeShape.extend({
  segment: adsConversionExportSegments,
  adId: z.string().trim().min(1).nullable().optional(),
  afterId: zodBigintAsString().optional(),
})

export const listAllChannelAdsExportRowsInput = withOrderedDateRange(
  allChannelAdsExportRowsShape.extend({
    limit: z.number().int().positive().max(1000),
  }),
)
export type ListAllChannelAdsExportRowsInput = z.input<
  typeof listAllChannelAdsExportRowsInput
>

const adsTransitionBase = {
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  to: adsConversionCapiStatusSchema.exclude(["pending", "sending"]),
  capiSentAt: z.date().optional(),
  /** Why a `failed` event did not go out: a reserved sweep marker, never raw provider text. */
  capiError: z.string().min(1).optional(),
}

/**
 * How an `AdsConversionEvent` ends: from `sending` under its lease (the send
 * job and the stale-lease sweep), or from `pending` without one (the expiry of
 * an event that never got a send).
 */
export const updateAdsCapiStatusInput = z.discriminatedUnion("from", [
  z.object({ ...adsTransitionBase, from: z.literal("pending") }),
  z.object({
    ...adsTransitionBase,
    from: z.literal("sending"),
    claimToken: z.string().min(1),
  }),
])
export type UpdateAdsCapiStatusInput = z.infer<typeof updateAdsCapiStatusInput>

export const retargetAdInput = z
  .object({
    segment: adsConversionExportSegments,
    adId: z.string().trim().min(1).nullable().optional(),
    since: z.coerce.date(),
    until: z.coerce.date(),
    integrationWhatsappId: zodBigintAsString().optional(),
    channel: adsConversionChannelSchema.optional(),
    integrationMessengerId: zodBigintAsString().optional(),
    integrationInstagramId: zodBigintAsString().optional(),
    adAccountId: z.string().trim().min(1),
    audienceName: z.string().trim().min(1).optional(),
    customAudienceId: z.string().trim().min(1).optional(),
  })
  .refine((input) => input.audienceName || input.customAudienceId, {
    message: "audienceName or customAudienceId is required",
    path: ["audienceName"],
  })
export type RetargetAdInput = z.input<typeof retargetAdInput>
