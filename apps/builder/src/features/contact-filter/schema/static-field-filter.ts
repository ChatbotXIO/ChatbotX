import {
  CONTACT_ACTIVITY_FILTERS,
  clickedAdSelectorSchema,
  contactBotPauseKindFilterValues,
  contactBotResumesAtOperators,
  contactBotStateFilterValues,
  contactFilterFields,
  isContactActivityFilterField,
  type OperatorType,
  operatorTypes,
  orderStatuses,
  parseContactActivityReferences,
  reviewRecommendationFilters,
} from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import {
  exactMatchValueIssue,
  getExactMatchField,
  MAX_CONTACT_IDENTIFIER_LENGTH,
} from "@chatbotx.io/utils/contact-identifier"
import { normalizeForMatch } from "@chatbotx.io/utils/normalize-for-match"
import { z } from "zod"
import { isChannelPostId } from "@/features/channel-posts/schema"
import type { ContactFilterSurface } from "./definitions"
import { sampleStringSchema } from "./shared"

const VALUELESS_OPERATORS = [
  operatorTypes.enum.isNotEmpty,
  operatorTypes.enum.isEmpty,
] as const satisfies readonly OperatorType[]

const BASE_OPERATORS = [
  operatorTypes.enum.eq,
  operatorTypes.enum.ne,
  operatorTypes.enum.isEmpty,
] as const satisfies readonly OperatorType[]

const SET_OPERATORS = [
  operatorTypes.enum.in,
  operatorTypes.enum.notIn,
  ...BASE_OPERATORS,
] as const satisfies readonly OperatorType[]

const PRESENCE_SET_OPERATORS = [
  operatorTypes.enum.in,
  operatorTypes.enum.notIn,
  operatorTypes.enum.isEmpty,
] as const satisfies readonly OperatorType[]

// Has any, has none, or in / not in the chosen pages.
const ANY_OR_SET_OPERATORS = [
  operatorTypes.enum.isNotEmpty,
  operatorTypes.enum.isEmpty,
  operatorTypes.enum.in,
  operatorTypes.enum.notIn,
] as const satisfies readonly OperatorType[]

const IN_OPERATORS = [
  operatorTypes.enum.in,
  operatorTypes.enum.notIn,
] as const satisfies readonly OperatorType[]

const BOOLEAN_OPERATORS = [
  operatorTypes.enum.eq,
  operatorTypes.enum.isEmpty,
] as const satisfies readonly OperatorType[]

// "Transferred to human": yes / no, or paused of the chosen kinds.
const BOOLEAN_OR_SET_OPERATORS = [
  operatorTypes.enum.eq,
  operatorTypes.enum.in,
  operatorTypes.enum.notIn,
  operatorTypes.enum.isEmpty,
] as const satisfies readonly OperatorType[]

const NON_NULLABLE_BOOLEAN_OPERATORS = [
  operatorTypes.enum.eq,
] as const satisfies readonly OperatorType[]

const TEXT_FREE_OPERATORS = [
  operatorTypes.enum.eq,
  operatorTypes.enum.ne,
  operatorTypes.enum.isNotEmpty,
  operatorTypes.enum.isEmpty,
  operatorTypes.enum.contains,
  operatorTypes.enum.notContains,
  operatorTypes.enum.startsWith,
  operatorTypes.enum.endsWith,
] as const satisfies readonly OperatorType[]

const RANGE_OPERATORS = [
  operatorTypes.enum.gt,
  operatorTypes.enum.lt,
  operatorTypes.enum.gte,
  operatorTypes.enum.lte,
  operatorTypes.enum.isBetween,
  operatorTypes.enum.notBetween,
] as const satisfies readonly OperatorType[]

const NUMBER_OPERATORS = [
  ...BASE_OPERATORS,
  ...RANGE_OPERATORS,
  operatorTypes.enum.contains,
  operatorTypes.enum.notContains,
  operatorTypes.enum.startsWith,
  operatorTypes.enum.endsWith,
] as const satisfies readonly OperatorType[]

const DATE_OPERATORS = [
  ...BASE_OPERATORS,
  ...RANGE_OPERATORS,
] as const satisfies readonly OperatorType[]

// "Last Delivered" is a plain date plus the explicit "has a value" operator.
const DATE_PRESENCE_OPERATORS = [
  ...DATE_OPERATORS,
  operatorTypes.enum.isNotEmpty,
] as const satisfies readonly OperatorType[]

// Longest "Sent message" text a condition may compare against.
const MAX_SENT_MESSAGE_FILTER_LENGTH = 1000

const bigintId = zodBigintIdAsString()

type IdSetRule = {
  max: number
  isId: (value: unknown) => boolean
  message: string
}

// Fields whose value is a set of bigint ids. Validated here so a non-numeric
// id is a 4xx instead of failing inside Postgres (500).
const STATIC_ID_SET_RULES: Record<string, IdSetRule> = {
  commentedOnPost: {
    max: 100,
    isId: isChannelPostId,
    message: "Commented posts require one to 100 unique bigint ids",
  },
  votedOnPoll: {
    max: 500,
    isId: (value) => bigintId.safeParse(value).success,
    message: "Polls require one to 500 unique numeric poll ids",
  },
}

// Fields whose value is a set of fixed values; anything else is a 4xx.
const STATIC_ENUM_VALUE_RULES: Record<string, readonly string[]> = {
  orderStatus: orderStatuses.options,
  reviewRecommendation: reviewRecommendationFilters.options,
  botState: contactBotStateFilterValues.options,
}

// Like the above, but only for `in` / `notIn`; the other operators of the field
// take their own values.
const STATIC_SET_ENUM_VALUE_RULES: Record<string, readonly string[]> = {
  conversationTransferredToHuman: contactBotPauseKindFilterValues.options,
}

const isEnumValueSet = (value: unknown, allowed: readonly string[]) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((item) => typeof item === "string" && allowed.includes(item))

const isUniqueIdSet = (value: unknown, rule: IdSetRule) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= rule.max &&
  new Set(value).size === value.length &&
  value.every(rule.isId)

const STATIC_OPERATOR_RULES: Record<string, readonly OperatorType[]> = {
  locale: BASE_OPERATORS,
  language: SET_OPERATORS,
  country: BASE_OPERATORS,
  continent: BASE_OPERATORS,
  gender: BASE_OPERATORS,
  source: SET_OPERATORS,
  currentChannel: SET_OPERATORS,
  inbox: SET_OPERATORS,
  tags: SET_OPERATORS,
  broadcastSent: SET_OPERATORS,
  broadcastDelivered: SET_OPERATORS,
  broadcastSeen: SET_OPERATORS,
  broadcastClicked: SET_OPERATORS,
  broadcastFailed: SET_OPERATORS,
  subscribedToDripCampaign: SET_OPERATORS,
  entryPointsLinks: SET_OPERATORS,
  conversationAssigned: SET_OPERATORS,
  isWithinWorkingHours: IN_OPERATORS,
  contactCreatedDateMinutesAgo: NUMBER_OPERATORS,
  lastSeenMinutesAgo: NUMBER_OPERATORS,
  lastInteractionMinutesAgo: NUMBER_OPERATORS,
  consecutiveAiFailures: NUMBER_OPERATORS,
  followerCountOnInstagram: NUMBER_OPERATORS,
  commentedOnPost: BASE_OPERATORS,
  // Activity-backed fields: Is (any of) / Is Not (none of) / Has no value.
  executedFlow: SET_OPERATORS,
  executedStep: SET_OPERATORS,
  keywordsReceived: SET_OPERATORS,
  completedWhatsAppFlows: SET_OPERATORS,
  clickedAd: SET_OPERATORS,
  clickedAdProvider: SET_OPERATORS,
  visitedWebPage: SET_OPERATORS,
  visitedWebParam: SET_OPERATORS,
  privateReplyReceived: SET_OPERATORS,
  originatedFromAd: SET_OPERATORS,
  originatedFromAdProvider: SET_OPERATORS,
  originatedFromWebPage: SET_OPERATORS,
  originatedFromWebParam: SET_OPERATORS,
  channelOrderCreated: ANY_OR_SET_OPERATORS,
  emailSent: SET_OPERATORS,
  emailDelivered: SET_OPERATORS,
  emailOpened: SET_OPERATORS,
  emailClicked: SET_OPERATORS,
  sentMessage: TEXT_FREE_OPERATORS,
  // Multi-value eq/ne = voted on any / none of the polls (relation-set
  // semantics); in/notIn are deliberately not offered.
  votedOnPoll: BASE_OPERATORS,
  lastDelivered: DATE_PRESENCE_OPERATORS,
  lastUserInputType: [
    operatorTypes.enum.eq,
    operatorTypes.enum.ne,
    operatorTypes.enum.isNotEmpty,
    operatorTypes.enum.isEmpty,
  ],

  subscribedToBroadcast: BOOLEAN_OPERATORS,
  interactedInLast24h: BOOLEAN_OPERATORS,
  conversationTransferredToHuman: BOOLEAN_OR_SET_OPERATORS,
  followUp: BOOLEAN_OPERATORS,
  archived: BOOLEAN_OPERATORS,
  blocked: BOOLEAN_OPERATORS,
  existingContact: BOOLEAN_OPERATORS,
  unreplied: BOOLEAN_OPERATORS,
  unread: BOOLEAN_OPERATORS,
  emailWasVerified: NON_NULLABLE_BOOLEAN_OPERATORS,
  optedInForEmail: NON_NULLABLE_BOOLEAN_OPERATORS,
  optedInForSms: NON_NULLABLE_BOOLEAN_OPERATORS,
  fromCtwaAd: BOOLEAN_OPERATORS,
  fromGoogleAd: BOOLEAN_OPERATORS,
  fromTiktokAd: BOOLEAN_OPERATORS,
  followsBusinessOnInstagram: BOOLEAN_OPERATORS,
  businessFollowsUserOnInstagram: BOOLEAN_OPERATORS,
  verifiedAccountOnInstagram: BOOLEAN_OPERATORS,

  fullName: TEXT_FREE_OPERATORS,
  lastComment: TEXT_FREE_OPERATORS,
  email: TEXT_FREE_OPERATORS,
  phone: TEXT_FREE_OPERATORS,
  hasContactInfo: PRESENCE_SET_OPERATORS,
  ctwaConversion: PRESENCE_SET_OPERATORS,
  orderStatus: PRESENCE_SET_OPERATORS,
  reviewRecommendation: PRESENCE_SET_OPERATORS,
  botState: IN_OPERATORS,
  botResumesAt: contactBotResumesAtOperators,
  orderMarked: BOOLEAN_OPERATORS,
  commentedDuringLive: BOOLEAN_OPERATORS,
  lastUserInput: TEXT_FREE_OPERATORS,
  timezone: BASE_OPERATORS,

  contactCreatedAt: DATE_OPERATORS,
  totalSpent: NUMBER_OPERATORS,
  numberOfOrders: NUMBER_OPERATORS,
  shoppingCartTotal: NUMBER_OPERATORS,
  shoppingCartSubtotal: NUMBER_OPERATORS,
  bought: DATE_OPERATORS,
  boughtItems: BASE_OPERATORS,
  shoppingCartContainsItems: BASE_OPERATORS,
  shoppingCartIsEmpty: NON_NULLABLE_BOOLEAN_OPERATORS,
  lastSent: DATE_OPERATORS,
  lastSeen: DATE_OPERATORS,
  lastInteraction: DATE_PRESENCE_OPERATORS,
  firstMessageAt: DATE_PRESENCE_OPERATORS,
}

/**
 * The authoritative operator allow-list per field — the same map
 * `staticFieldFilter`'s `superRefine` validates against, so a caller can
 * never see an operator the schema itself would reject. Exposed for the
 * public API's filter-fields discovery endpoint
 * (`features/contacts/api/public/filter-fields.ts`).
 */
export const enabledOperatorsForStaticField = (
  field: string,
): readonly OperatorType[] =>
  getExactMatchField(field)?.operators ??
  STATIC_OPERATOR_RULES[field] ??
  TEXT_FREE_OPERATORS

const isValuelessOperator = (operator: OperatorType): boolean =>
  (VALUELESS_OPERATORS as readonly OperatorType[]).includes(operator)

const isSetOperator = (operator: OperatorType): boolean =>
  operator === operatorTypes.enum.in || operator === operatorTypes.enum.notIn

const isIntervalOperator = (operator: OperatorType): boolean =>
  operator === operatorTypes.enum.isBetween ||
  operator === operatorTypes.enum.notBetween

const hasValue = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.length > 0 &&
      value.every((item) => typeof item === "string" && item)
    : typeof value === "string" && value.length > 0

type StaticFieldFilterOptions = {
  /** Where the condition is used; defaults to `contacts`. */
  surface?: ContactFilterSurface
}

// An id is not free text: the schema bounds it by `MAX_CONTACT_IDENTIFIER_LENGTH`
// (what can be stored and arrive inbound), not the 255 of a typed text value.
const identifierValueSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_CONTACT_IDENTIFIER_LENGTH)

const staticFieldConditionShape = <T extends string>(field: T) => {
  const valueSchema = getExactMatchField(field)
    ? identifierValueSchema
    : sampleStringSchema
  return {
    field: z
      .literal(field)
      .describe(
        "Contact filter field key. Valid keys and their operators are listed by `contacts.listFilterFields`.",
      ),
    operator: operatorTypes.describe(
      "Comparison operator. Allowed operators depend on the field; see `contacts.listFilterFields` (`isEmpty`/`isNotEmpty` take no value; `isBetween`/`notBetween` take a two-item value).",
    ),
    value: z
      .union([
        valueSchema,
        z.array(valueSchema),
        z.tuple([valueSchema, valueSchema]),
      ])
      .optional()
      .describe(
        "Value to compare: a string, an array of ids/strings for `in`/`notIn`, or a two-item `[from, to]` array for `isBetween`/`notBetween`. Omit for `isEmpty`/`isNotEmpty`.",
      ),
  }
}

type StaticFieldCondition = z.infer<
  z.ZodObject<ReturnType<typeof staticFieldConditionShape<string>>>
>

/** The checks of a `{ field, operator, value }` condition on `field`. */
const refineStaticFieldCondition =
  (field: string, surface: ContactFilterSurface) =>
  (condition: StaticFieldCondition, ctx: z.RefinementCtx): void => {
    const exactMatchField = getExactMatchField(field)
    const enabledOperators = enabledOperatorsForStaticField(field)
    if (!enabledOperators.includes(condition.operator)) {
      ctx.addIssue({
        code: "custom",
        message: "Operator is not supported for this field",
        path: ["operator"],
      })
      return
    }

    if (isValuelessOperator(condition.operator)) {
      return
    }

    if (exactMatchField) {
      // The flow Condition step resolves `{{variables}}` before matching, so a
      // placeholder is a value there; every other surface rejects it, as an
      // unresolved one would match nobody.
      const message = exactMatchValueIssue(field, exactMatchField, {
        operator: condition.operator,
        value: condition.value,
        allowPlaceholders: surface === "flowCondition",
      })
      if (message) {
        ctx.addIssue({ code: "custom", message, path: ["value"] })
      }
      return
    }

    const idSetRule = STATIC_ID_SET_RULES[field]
    if (idSetRule) {
      if (!isUniqueIdSet(condition.value, idSetRule)) {
        ctx.addIssue({
          code: "custom",
          message: idSetRule.message,
          path: ["value"],
        })
      }
      return
    }

    const enumValues =
      STATIC_ENUM_VALUE_RULES[field] ??
      (isSetOperator(condition.operator)
        ? STATIC_SET_ENUM_VALUE_RULES[field]
        : undefined)
    if (enumValues) {
      if (!isEnumValueSet(condition.value, enumValues)) {
        ctx.addIssue({
          code: "custom",
          message: `Values must be one or more of: ${enumValues.join(", ")}`,
          path: ["value"],
        })
      }
      return
    }

    if (isContactActivityFilterField(field)) {
      const config = CONTACT_ACTIVITY_FILTERS[field]
      if (!parseContactActivityReferences(config, condition.value)) {
        const fixedValues = Object.keys(config.fixedReferences)
        const accepted = [
          ...(config.valueFormat === "fixed"
            ? []
            : [`${config.valueFormat} ids`]),
          ...fixedValues,
        ]
        ctx.addIssue({
          code: "custom",
          message: `Values must be ${accepted.join(" or ")} (one to 500)`,
          path: ["value"],
        })
      }
      return
    }

    if (field === "sentMessage") {
      if (
        typeof condition.value !== "string" ||
        normalizeForMatch(condition.value).trim() === "" ||
        condition.value.length > MAX_SENT_MESSAGE_FILTER_LENGTH
      ) {
        ctx.addIssue({
          code: "custom",
          message: `Sent message requires text of at most ${MAX_SENT_MESSAGE_FILTER_LENGTH} characters`,
          path: ["value"],
        })
      }
      return
    }

    if (isIntervalOperator(condition.operator)) {
      if (!(Array.isArray(condition.value) && condition.value.length === 2)) {
        ctx.addIssue({
          code: "custom",
          message: "Interval operators require two values",
          path: ["value"],
        })
      }
      return
    }

    if (!hasValue(condition.value)) {
      ctx.addIssue({
        code: "custom",
        message: "Operator requires a value",
        path: ["value"],
      })
    }
  }

export const staticFieldFilter = <T extends string>(
  field: T,
  { surface = "contacts" }: StaticFieldFilterOptions = {},
) =>
  z
    .object(staticFieldConditionShape(field))
    .superRefine(refineStaticFieldCondition(field, surface))

/**
 * `clickedAd`: the saved numeric ad ids (`value`), or the exact selector
 * `adClick` (one ad of one network in a time range, matched on one click).
 * The two are mutually exclusive, so an old condition keeps its meaning.
 * `adClick` holds inbox ids no template rewrites, so it stays off the flow
 * Condition step.
 */
export const clickedAdFilter = (surface: ContactFilterSurface) =>
  z
    .object({
      ...staticFieldConditionShape(contactFilterFields.enum.clickedAd),
      adClick: clickedAdSelectorSchema
        .optional()
        .describe(
          "Exact selector instead of `value`: contacts with one ad click matching every part at once (network, ad key or unknown ad, time range, channel, inboxes). Use with operator `in` and no `value`.",
        ),
    })
    .superRefine((condition, ctx) => {
      const { adClick, ...rest } = condition
      if (adClick === undefined) {
        refineStaticFieldCondition(condition.field, surface)(rest, ctx)
        return
      }
      if (surface !== "contacts") {
        ctx.addIssue({
          code: "custom",
          message: "`adClick` is not supported here",
          path: ["adClick"],
        })
      }
      if (condition.operator !== operatorTypes.enum.in) {
        ctx.addIssue({
          code: "custom",
          message: "`adClick` takes the `in` operator",
          path: ["operator"],
        })
      }
      if (condition.value !== undefined) {
        ctx.addIssue({
          code: "custom",
          message: "Send either `value` or `adClick`, not both",
          path: ["value"],
        })
      }
    })
