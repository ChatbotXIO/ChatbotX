import {
  type OperatorType,
  operatorTypes,
} from "@chatbotx.io/database/partials"
import {
  EXACT_MATCH_FIELDS,
  getExactMatchField,
  normalizeExactMatchInput,
} from "@chatbotx.io/utils/contact-identifier"
import { enabledOperatorsForStaticField } from "../schema/static-field-filter"
import type { ConditionOption, FieldConfig } from "./contact-filter-config"
import type { CustomFieldValueInputKind } from "./custom-field-filter-config"
import type { ResolvedValueInput } from "./value-input-kind"

type StaticFieldValueInputKind =
  | CustomFieldValueInputKind
  | "field"
  | "textList"
  | "multiSelect"

type StaticFieldRule = {
  enabledOperators: readonly OperatorType[]
  singleInput: StaticFieldValueInputKind
  intervalInput?: StaticFieldValueInputKind
  /** Input for `in`/`notIn`, when it differs from `singleInput`. */
  setInput?: StaticFieldValueInputKind
  /**
   * List `enabledOperators` first, in their order (the first is the default for
   * a new condition). Omitted: `STATIC_FIELD_OPERATOR_ORDER` applies.
   */
  enabledOperatorsFirst?: true
}

const STATIC_FIELD_OPERATOR_ORDER = [
  operatorTypes.enum.in,
  operatorTypes.enum.notIn,
  operatorTypes.enum.eq,
  operatorTypes.enum.ne,
  operatorTypes.enum.isNotEmpty,
  operatorTypes.enum.isEmpty,
  operatorTypes.enum.gt,
  operatorTypes.enum.lt,
  operatorTypes.enum.gte,
  operatorTypes.enum.lte,
  operatorTypes.enum.contains,
  operatorTypes.enum.notContains,
  operatorTypes.enum.startsWith,
  operatorTypes.enum.endsWith,
  operatorTypes.enum.isBetween,
  operatorTypes.enum.notBetween,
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

const BOOLEAN_OPERATORS = [
  operatorTypes.enum.eq,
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

const TEXT_SEARCH_OPERATORS = [
  operatorTypes.enum.contains,
  operatorTypes.enum.notContains,
  operatorTypes.enum.startsWith,
  operatorTypes.enum.endsWith,
] as const satisfies readonly OperatorType[]

const dropdownRule = {
  enabledOperators: BASE_OPERATORS,
  singleInput: "field",
} as const satisfies StaticFieldRule

const relationSetRule = {
  enabledOperators: SET_OPERATORS,
  singleInput: "field",
} as const satisfies StaticFieldRule

const PRESENCE_SET_OPERATORS = [
  operatorTypes.enum.in,
  operatorTypes.enum.notIn,
  operatorTypes.enum.isEmpty,
] as const satisfies readonly OperatorType[]

const presenceSetRule = {
  enabledOperators: PRESENCE_SET_OPERATORS,
  singleInput: "field",
} as const satisfies StaticFieldRule

// "Orders from Meta Business Suite": "has any" first, so it is the default.
const anyOrSetRule = {
  enabledOperators: enabledOperatorsForStaticField("channelOrderCreated"),
  singleInput: "field",
  enabledOperatorsFirst: true,
} as const satisfies StaticFieldRule

const booleanRule = {
  enabledOperators: BOOLEAN_OPERATORS,
  singleInput: "boolean",
} as const satisfies StaticFieldRule

// "Transferred to human": yes / no, or the chosen kinds of pause. "Is" first and
// the default, as before.
const booleanOrPauseKindRule = {
  enabledOperators: enabledOperatorsForStaticField(
    "conversationTransferredToHuman",
  ),
  singleInput: "boolean",
  setInput: "multiSelect",
  enabledOperatorsFirst: true,
} as const satisfies StaticFieldRule

const nonNullableBooleanRule = {
  enabledOperators: NON_NULLABLE_BOOLEAN_OPERATORS,
  singleInput: "boolean",
} as const satisfies StaticFieldRule

const textFreeRule = {
  enabledOperators: TEXT_FREE_OPERATORS,
  singleInput: "text",
} as const satisfies StaticFieldRule

const numberRule = {
  enabledOperators: [
    ...BASE_OPERATORS,
    ...RANGE_OPERATORS,
    ...TEXT_SEARCH_OPERATORS,
  ],
  singleInput: "number",
  intervalInput: "numberInterval",
} as const satisfies StaticFieldRule

const dateRule = {
  enabledOperators: [...BASE_OPERATORS, ...RANGE_OPERATORS],
  singleInput: "datetime",
  intervalInput: "datetimeInterval",
} as const satisfies StaticFieldRule

// "Last Delivered": a date plus the explicit "has a value" operator.
const datePresenceRule = {
  ...dateRule,
  enabledOperators: [
    ...BASE_OPERATORS,
    operatorTypes.enum.isNotEmpty,
    ...RANGE_OPERATORS,
  ],
} as const satisfies StaticFieldRule

// Exact-match fields (a contact id, channel ids): one typed value for is / is
// not, a pasted list for is any of / is none of.
const exactMatchRule = (
  enabledOperators: readonly OperatorType[],
): StaticFieldRule => ({
  enabledOperators,
  singleInput: "text",
  setInput: "textList",
  // `is` first and the default, as the shape map lists them.
  enabledOperatorsFirst: true,
})

export const staticFieldRules: Record<string, StaticFieldRule> = {
  ...Object.fromEntries(
    [...EXACT_MATCH_FIELDS].map(([field, { operators }]) => [
      field,
      exactMatchRule(operators),
    ]),
  ),
  locale: dropdownRule,
  language: relationSetRule,
  country: dropdownRule,
  continent: dropdownRule,
  gender: dropdownRule,
  source: relationSetRule,
  currentChannel: relationSetRule,
  inbox: relationSetRule,
  hasOpportunity: dropdownRule,
  hasOpenOpportunity: dropdownRule,
  hasWonOpportunity: dropdownRule,
  hasLostOpportunity: dropdownRule,
  appliedJobs: dropdownRule,
  tags: relationSetRule,
  completedWhatsAppFlows: relationSetRule,
  clickedAd: relationSetRule,
  clickedAdProvider: relationSetRule,
  visitedWebPage: relationSetRule,
  visitedWebParam: relationSetRule,
  privateReplyReceived: relationSetRule,
  originatedFromAd: relationSetRule,
  originatedFromAdProvider: relationSetRule,
  originatedFromWebPage: relationSetRule,
  originatedFromWebParam: relationSetRule,
  channelOrderCreated: anyOrSetRule,
  messengerList: dropdownRule,
  subscribedToDripCampaign: relationSetRule,
  conversationAssigned: relationSetRule,
  entryPointsLinks: relationSetRule,
  sentMessage: textFreeRule,
  keywordsReceived: relationSetRule,
  executedFlow: relationSetRule,
  questionnaireStarted: dropdownRule,
  questionnaireInProgress: dropdownRule,
  questionnaireFinished: dropdownRule,
  votedOnPoll: dropdownRule,
  commentedOnPost: dropdownRule,
  reactedOnPost: dropdownRule,
  broadcastSent: relationSetRule,
  broadcastDelivered: relationSetRule,
  broadcastSeen: relationSetRule,
  broadcastClicked: relationSetRule,
  broadcastFailed: relationSetRule,
  emailSent: relationSetRule,
  emailDelivered: relationSetRule,
  emailOpened: relationSetRule,
  emailClicked: relationSetRule,
  boughtItems: dropdownRule,
  shoppingCartContainsItems: dropdownRule,
  currentDayOfWeek: dropdownRule,
  currentMonth: dropdownRule,

  subscribedToBroadcast: booleanRule,
  interactedInLast24h: booleanRule,
  conversationTransferredToHuman: booleanOrPauseKindRule,
  followUp: booleanRule,
  archived: booleanRule,
  blocked: booleanRule,
  existingContact: booleanRule,
  isGuestUser: booleanRule,
  subjectToEuRules: booleanRule,
  instagramStoryReply: booleanRule,
  followsBusinessOnInstagram: booleanRule,
  businessFollowsUserOnInstagram: booleanRule,
  verifiedAccountOnInstagram: booleanRule,
  unreplied: booleanRule,
  unread: booleanRule,
  phoneWasVerified: booleanRule,
  optedInForSms: nonNullableBooleanRule,
  emailWasVerified: nonNullableBooleanRule,
  optedInForEmail: nonNullableBooleanRule,
  shoppingCartIsEmpty: nonNullableBooleanRule,
  lastSentMessageFailed: booleanRule,
  fromCtwaAd: booleanRule,
  fromGoogleAd: booleanRule,
  fromTiktokAd: booleanRule,

  fullName: textFreeRule,
  lastComment: textFreeRule,
  phone: textFreeRule,
  email: textFreeRule,
  hasContactInfo: presenceSetRule,
  ctwaConversion: presenceSetRule,
  orderStatus: presenceSetRule,
  reviewRecommendation: presenceSetRule,
  botState: {
    enabledOperators: [operatorTypes.enum.in, operatorTypes.enum.notIn],
    singleInput: "field",
  },
  orderMarked: booleanRule,
  commentedDuringLive: booleanRule,
  lastUserInput: textFreeRule,

  contactCreatedAt: dateRule,
  // Compared with the time the bot resumes: no `ne`, `notBetween` or `isEmpty`.
  botResumesAt: {
    ...dateRule,
    enabledOperators: enabledOperatorsForStaticField("botResumesAt"),
  },
  lastSent: dateRule,
  lastDelivered: datePresenceRule,
  lastSeen: dateRule,
  lastInteraction: datePresenceRule,
  firstMessageAt: datePresenceRule,
  currentDate: dateRule,
  bought: dateRule,

  contactCreatedDateMinutesAgo: numberRule,
  timezone: dropdownRule,
  followerCountOnInstagram: numberRule,
  lastSeenMinutesAgo: numberRule,
  lastInteractionMinutesAgo: numberRule,
  consecutiveAiFailures: numberRule,
  lastTotalTaggedUsers: numberRule,
  lastTotalNewTaggedUsers: numberRule,
  currentDayOfMonth: numberRule,
  totalSpent: numberRule,
  numberOfOrders: numberRule,
  shoppingCartTotal: numberRule,
  shoppingCartSubtotal: numberRule,

  executedStep: relationSetRule,
  currentTime: {
    enabledOperators: [
      ...BASE_OPERATORS,
      operatorTypes.enum.isBetween,
      operatorTypes.enum.notBetween,
    ],
    singleInput: "none",
    intervalInput: "none",
  },
  isWithinWorkingHours: {
    enabledOperators: [operatorTypes.enum.in, operatorTypes.enum.notIn],
    singleInput: "field",
  },
  lastUserInputType: {
    enabledOperators: [
      operatorTypes.enum.eq,
      operatorTypes.enum.ne,
      operatorTypes.enum.isNotEmpty,
      operatorTypes.enum.isEmpty,
    ],
    singleInput: "field",
  },
}

const fallbackRule = textFreeRule

const getStaticFieldRule = (config: FieldConfig): StaticFieldRule =>
  staticFieldRules[config.name] ?? fallbackRule

const isIntervalOperator = (operator?: string): operator is OperatorType =>
  operator === operatorTypes.enum.isBetween ||
  operator === operatorTypes.enum.notBetween

const isSetOperator = (operator?: string): operator is OperatorType =>
  operator === operatorTypes.enum.in || operator === operatorTypes.enum.notIn

const isValuelessOperator = (operator?: string): operator is OperatorType =>
  operator === operatorTypes.enum.isNotEmpty ||
  operator === operatorTypes.enum.isEmpty

const getDefaultValueForInputKind = (
  kind: StaticFieldValueInputKind,
): string | string[] => {
  switch (kind) {
    case "numberInterval":
      return ["0", "0"]
    case "datetimeInterval":
      return ["", ""]
    default:
      return ""
  }
}

/** The rule's own leading operators, then every other one (shown disabled). */
const operatorDisplayOrder = (rule: StaticFieldRule): OperatorType[] => {
  const leading = rule.enabledOperatorsFirst ? rule.enabledOperators : []
  return [
    ...leading,
    ...STATIC_FIELD_OPERATOR_ORDER.filter(
      (operator) => !leading.includes(operator),
    ),
  ]
}

export const getStaticFieldConditionOptions = (
  config: FieldConfig,
  conditionOptions: ConditionOption[],
): ConditionOption[] => {
  const rule = getStaticFieldRule(config)
  const enabledOperators = new Set(rule.enabledOperators)
  const optionByOperator = new Map(
    conditionOptions.map((option) => [option.value, option]),
  )

  return operatorDisplayOrder(rule).map((operator) => {
    const option = optionByOperator.get(operator)
    return {
      value: operator,
      label: option?.label ?? operator,
      disabled: !enabledOperators.has(operator),
    }
  })
}

const resolveInputKind = (
  rule: StaticFieldRule,
  operator: string | undefined,
): StaticFieldValueInputKind => {
  if (isIntervalOperator(operator) && rule.intervalInput) {
    return rule.intervalInput
  }
  return isSetOperator(operator) && rule.setInput
    ? rule.setInput
    : rule.singleInput
}

export const getStaticFieldValueInputConfig = (
  config: FieldConfig | undefined,
  operator: string | undefined,
): ResolvedValueInput | undefined => {
  if (
    !config ||
    config.customFieldId ||
    config.topicId ||
    config.pipelineItem
  ) {
    return
  }
  if (isValuelessOperator(operator)) {
    return { kind: "none", defaultValue: "" }
  }

  const rule = getStaticFieldRule(config)
  const kind = resolveInputKind(rule, operator)

  if (kind === "field") {
    return
  }

  return {
    kind,
    defaultValue: getDefaultValueForInputKind(kind),
  }
}

export const getDefaultStaticFieldValue = (
  config: FieldConfig | undefined,
  operator: string | undefined,
): string | string[] => {
  if (isSetOperator(operator)) {
    return []
  }

  return getStaticFieldValueInputConfig(config, operator)?.defaultValue ?? ""
}

export const staticFieldOperatorRequiresArrayValue = (
  config: FieldConfig | undefined,
  operator: string | undefined,
): boolean => {
  const input = getStaticFieldValueInputConfig(config, operator)
  return (
    isSetOperator(operator) ||
    input?.kind === "numberInterval" ||
    input?.kind === "datetimeInterval"
  )
}

/** How a pasted list of ids is read, for a field that matches an id exactly. */
export type TextListConfig = {
  /** Turns one pasted value into what is stored, or `null` when it is not a valid id. */
  normalize: (raw: string) => string | null
  /** Ids the sender chooses may hold commas, so only line breaks separate them. */
  freeText: boolean
}

/**
 * A contact id must be a numeric id, a channel id goes through the registry's
 * normalization (a WhatsApp ID keeps its digits). With variables on (flow
 * Condition step) a channel id's `{{variable}}` is kept as typed and resolved at
 * run time.
 */
export const getTextListConfig = (
  config: FieldConfig | undefined,
  enableVariables: boolean,
): TextListConfig | undefined => {
  const exactMatchField = config && getExactMatchField(config.name)
  if (!exactMatchField) {
    return
  }
  return {
    normalize: (raw) =>
      normalizeExactMatchInput(exactMatchField, raw, enableVariables),
    freeText: exactMatchField.identifier?.kind.freeText === true,
  }
}
