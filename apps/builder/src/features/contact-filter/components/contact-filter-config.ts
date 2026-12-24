import {
  contactLanguageOptions,
  contactLocaleOptions,
  contactTimezoneOptions,
} from "@chatbotx.io/business/contact-locale"
import {
  type ChannelType,
  type ClickedAdSelector,
  CONTACT_ACTIVITY_FILTERS,
  CONTACT_ACTIVITY_TRACKED_FIELDS,
  type ContactBotPauseKindFilterValue,
  type ContactBotStateFilterValue,
  type ContactFilterField,
  type ContactInfoFilterValue,
  type ContactInfoType,
  contactBotPauseKindFilterValues,
  contactBotStateFilterValues,
  contactFilterFields,
  contactInfoFilterValues,
  contactInfoTypes,
  contactSources,
  type FormFieldType,
  formFieldTypes,
  isContactActivityFilterField,
  lastUserInputTypes,
  NO_TOPIC_FIXED_VALUE,
  type OperatorType,
  operatorTypes,
  orderStatuses,
  type PipelineItemFilterAttribute,
  type ReviewRecommendationFilter,
  reviewRecommendationFilters,
} from "@chatbotx.io/database/partials"
import type { SelectOption } from "@chatbotx.io/ui/components/form/select-field"
import { channelTypes } from "@chatbotx.io/utils/channel"
import {
  CONTACT_IDENTIFIER_FILTERS,
  contactIdentifierFilterFields,
  getExactMatchField,
} from "@chatbotx.io/utils/contact-identifier"
import { channelLabel } from "@/features/inboxes/lib/channel-label"
import { languageOptions } from "@/features/integration-whatsapp/message-templates/type"
import type { PipelineOptionsResponse } from "@/features/pipelines/schema/resource"
import {
  allContinentOptions,
  allCountryOptions,
} from "@/features/workspaces/schema/types"
import { buildFilterValueLabels } from "../lib/filter-value-labels"
import {
  CONTACT_FILTER_FIELD_DEFINITIONS,
  type ContactFilterFieldDefinition,
  type ContactFilterOptionSource,
  type ContactFilterSchemaKind,
  type ContactFilterSurface,
  type CtwaRetargetCondition,
  type CtwaRetargetSegment,
  convertCustomFieldTypeToConditionType,
  isFieldOnSurface,
} from "../schema"
import type { ResolveFilterValueLabelsResponse } from "../schema/value-labels"
import { buildPipelineItemConfigs } from "./pipeline-item-filter-config"

const isContactActivityTrackedField = (field: string): boolean =>
  CONTACT_ACTIVITY_TRACKED_FIELDS.some((tracked) => tracked === field)

export type ConditionOption = {
  value: OperatorType
  label: string
  disabled?: boolean
}

export type FieldConfig = {
  /** `ContactFilterField` for static fields, `customField:<id>` for custom fields, `botField:<id>` for bot fields, `couponTopic:<id>` for coupon topics. */
  name: string
  /** Set for dynamic custom-field configs; identifies the workspace custom field. */
  customFieldId?: string
  /**
   * Raw custom/bot field type from the workspace, used for operator rules —
   * shared by `customField` and `botField` configs (`custom-field-filter-config.ts`
   * only ever reads this by value, not by which dynamic kind set it).
   */
  customFieldType?: string
  /** Set for dynamic bot-field configs; identifies the workspace bot field. */
  botFieldId?: string
  /** Set for dynamic coupon-topic configs; identifies the workspace coupon topic. */
  topicId?: string
  /** Set for dynamic "Gamification scores" configs; identifies the leaderboard. */
  leaderboardId?: string
  /** Set for dynamic "pipeline item" configs: which attribute of which pipeline (`null` = any). */
  pipelineItem?: {
    attribute: PipelineItemFilterAttribute
    pipelineId: string | null
  }
  /** Operator labels that replace the generic ones for this field only. */
  operatorLabels?: Partial<Record<OperatorType, string>>
  /** Display label override (custom field / coupon topic name); static fields fall back to i18n. */
  label?: string
  formField: FormFieldType
  group: ContactFilterFieldGroup
  options?: SelectOption[]
  /** What `in` / `notIn` offer to pick, when that is only part of `options`. */
  setOptions?: SelectOption[]
  /**
   * Display-only labels for the ids the current filter references, looked up
   * by id (see `use-filter-value-labels.ts`). Set once loaded, for fields whose
   * values are entity ids; a value missing from it no longer exists. Pickers
   * keep using `options`.
   */
  valueLabels?: SelectOption[]
  optionSource?: ContactFilterOptionSource
  /** Retired field: still rendered/validated, but omitted from the picker. */
  hidden?: boolean
  /**
   * Set for a channel id field (WhatsApp ID, BSUID, PSID, ...): a sample id for
   * the input placeholder.
   */
  identifier?: { example: string }
  /**
   * Values are text the user typed or pasted (ids), not picked from a list, so
   * a long list is shown as its first few values and a "+N more" count.
   */
  freeTextValues?: true
  /** Already-translated note the condition dialog shows under the value input. */
  hint?: string
}

/** Minimal workspace custom field shape needed to build a per-field filter config. */
export type CustomFieldFilterOption = {
  id: string
  name: string
  type?: string
}

export type ContactFilterFieldGroup =
  | "contactInfo"
  | "opportunity"
  | "instagram"
  | "analytics"
  | "facebookInstagramComment"
  | "broadcastWhatsapp"
  | "email"
  | "systemTime"
  | "ecommerce"
  | "systemFields"
  | "topicCoupon"
  | "leaderboard"
  | "pipeline"
  | "customFields"
  | "botFields"
  | "ctwaAds"
  // A channel with id fields gets a group named after it (Instagram joins its
  // existing group).
  | ChannelType

type GroupedContactFilterFieldGroup = Exclude<
  ContactFilterFieldGroup,
  "contactInfo"
>

/**
 * Transient shape used by the “add condition” dialog before
 * `singleContactFilterConditionSchema` parsing.
 */
export type ContactFilterConditionFormDraft = {
  field: string
  operator: string
  value: string | string[]
}

const schemaKindToFormField = (
  kind: ContactFilterSchemaKind,
): FormFieldType => {
  switch (kind) {
    case "boolean":
      return formFieldTypes.enum.boolean
    case "text":
      return formFieldTypes.enum.text
    case "multiSelect":
      return formFieldTypes.enum.multiSelect
    case "select":
      return formFieldTypes.enum.select
    case "datetime":
      return formFieldTypes.enum.datetime
    case "number":
      return formFieldTypes.enum.number
    default: {
      const _exhaustive: never = kind
      return _exhaustive
    }
  }
}

const getChannelMultiSelectOptions = (
  t: (key: string) => string,
): SelectOption[] => [
  { label: t("fields.omnichannel.label"), value: "omnichannel" },
  { label: t("fields.webchat.label"), value: "webchat" },
  { label: t("fields.messenger.label"), value: "messenger" },
  { label: t("fields.whatsapp.label"), value: "whatsapp" },
  { label: t("fields.zalo.label"), value: "zalo" },
  { label: t("fields.zaloPersonal.label"), value: "zaloPersonal" },
  { label: t("fields.smtp.label"), value: "smtp" },
  { label: t("fields.telegram.label"), value: "telegram" },
  { label: t("fields.instagram.label"), value: "instagram" },
  { label: t("fields.tiktok.label"), value: "tiktok" },
  { label: t("fields.tiktokPersonal.label"), value: "tiktokPersonal" },
]

const getContactSourceOptions = (t: (key: string) => string): SelectOption[] =>
  contactSources.options.map((source) => ({
    label: t(`condition.sources.${source}`),
    value: source,
  }))

export const getBooleanOptions = (
  t: (key: string) => string,
): SelectOption[] => [
  { label: t("fields.boolean.true"), value: "true" },
  { label: t("fields.boolean.false"), value: "false" },
]

const CONTACT_INFO_TYPE_LABEL_KEYS = {
  phone: "fields.phone.label",
  email: "fields.email.label",
} as const satisfies Record<ContactInfoType, string>

/** Atomic phone/email options for the `contactInfoUpdated` trigger source. */
export const getContactInfoTypeOptions = (
  t: (key: string) => string,
): SelectOption[] =>
  contactInfoTypes.options.map((infoType) => ({
    label: t(CONTACT_INFO_TYPE_LABEL_KEYS[infoType]),
    value: infoType,
  }))

const CONTACT_INFO_FILTER_LABEL_KEYS = {
  phone: "fields.phone.label",
  email: "fields.email.label",
  phoneAndEmail: "fields.phoneAndEmail.label",
} as const satisfies Record<ContactInfoFilterValue, string>

/** Phone / Email / Phone+Email options for the `hasContactInfo` filter. */
export const getContactInfoFilterOptions = (
  t: (key: string) => string,
): SelectOption[] =>
  contactInfoFilterValues.options.map((value) => ({
    label: t(CONTACT_INFO_FILTER_LABEL_KEYS[value]),
    value,
  }))

// The inbox filters' own labels, so both places name a state the same way.
const BOT_STATE_LABEL_KEYS = {
  handling: "inboxFilters.rail.aiHandling",
  turnedOff: "inboxFilters.rail.aiTurnedOff",
  handedOver: "inboxFilters.rail.aiHandedOver",
} as const satisfies Record<ContactBotStateFilterValue, string>

const BOT_PAUSE_KIND_LABEL_KEYS = {
  scheduled: "condition.botPauseKinds.scheduled",
  forever: "condition.botPauseKinds.forever",
} as const satisfies Record<ContactBotPauseKindFilterValue, string>

const REVIEW_RECOMMENDATION_LABEL_KEYS = {
  positive: "inboxFilters.rail.reviewsRecommends",
  negative: "inboxFilters.rail.reviewsDoesNotRecommend",
  unknown: "condition.reviewRecommendationUnknown",
} as const satisfies Record<ReviewRecommendationFilter, string>

const getLocaleOptions = (t: (key: string) => string): SelectOption[] => {
  const localeOptions = [...languageOptions]
  const existingValues = new Set(localeOptions.map((option) => option.value))
  const contactLanguageLabelByLocale = new Map<string, string>(
    contactLanguageOptions.map((option) => [option.locale, t(option.labelKey)]),
  )

  for (const option of contactLocaleOptions) {
    if (existingValues.has(option.value)) {
      continue
    }

    localeOptions.push({
      label: contactLanguageLabelByLocale.get(option.value) ?? option.label,
      value: option.value,
    })
    existingValues.add(option.value)
  }

  return localeOptions
}

const resolveContactFilterOptions = (
  optionSource: ContactFilterOptionSource,
  ctx: {
    t: (key: string) => string
    channelOptions: SelectOption[]
    inboxOptions: SelectOption[]
    tagOptions: SelectOption[]
    flowVersionOptions: SelectOption[]
    broadcastOptions: SelectOption[]
    sequenceOptions: SelectOption[]
    pollOptions: SelectOption[]
    reflinkOptions: SelectOption[]
    assigneeOptions: SelectOption[]
    channelPostOptions: SelectOption[]
    workingHourOptions: SelectOption[]
    flowNodeOptions: SelectOption[]
    productOptions: SelectOption[]
  },
): SelectOption[] | undefined => {
  switch (optionSource) {
    case "none":
      return
    case "contactInfoFilterValues":
      return getContactInfoFilterOptions(ctx.t)
    case "languages":
      return getLocaleOptions(ctx.t)
    case "timezones":
      return contactTimezoneOptions
    case "countries":
      return allCountryOptions
    case "continents":
      return allContinentOptions
    case "gender":
      return [
        { label: ctx.t("fields.gender.male"), value: "male" },
        { label: ctx.t("fields.gender.female"), value: "female" },
        { label: ctx.t("fields.gender.unknown"), value: "unknown" },
      ]
    case "lastUserInputTypes":
      return lastUserInputTypes.options.map((type) => ({
        label: ctx.t(`fields.lastUserInputTypes.${type}`),
        value: type,
      }))
    case "contactSources":
      return getContactSourceOptions(ctx.t)
    case "channels":
      return ctx.channelOptions
    case "inboxes":
      return ctx.inboxOptions
    case "tags":
      return ctx.tagOptions
    case "flows":
      return ctx.flowVersionOptions
    case "flowNodes":
      return ctx.flowNodeOptions
    // Searched on the server by the value field, not listed up front. Email
    // topics carry the one fixed choice that is not a topic row. Web pages and
    // campaign parameters are searched by prefix on the server too.
    case "keywords":
    case "whatsappFlows":
    case "ads":
    case "webPages":
    case "webParams":
      return
    case "adProviders":
      return Object.keys(
        CONTACT_ACTIVITY_FILTERS.clickedAdProvider.fixedReferences,
      ).map((provider) => ({
        label: ctx.t(`condition.fields.adProviders.${provider}`),
        value: provider,
      }))
    case "emailTopics":
      return [
        { label: ctx.t("condition.noTopic"), value: NO_TOPIC_FIXED_VALUE },
      ]
    case "broadcasts":
      return ctx.broadcastOptions
    case "sequences":
      return ctx.sequenceOptions
    case "polls":
      return ctx.pollOptions
    case "reflinks":
      return ctx.reflinkOptions
    case "assignees":
      return ctx.assigneeOptions
    case "channelPosts":
      return ctx.channelPostOptions
    case "workingHours":
      return ctx.workingHourOptions
    case "products":
      return ctx.productOptions
    case "orderStatuses":
      return orderStatuses.options.map((status) => ({
        label: ctx.t(`orders.statuses.${status}`),
        value: status,
      }))
    case "reviewRecommendations":
      return reviewRecommendationFilters.options.map((recommendation) => ({
        label: ctx.t(REVIEW_RECOMMENDATION_LABEL_KEYS[recommendation]),
        value: recommendation,
      }))
    case "botStates":
      return contactBotStateFilterValues.options.map((state) => ({
        label: ctx.t(BOT_STATE_LABEL_KEYS[state]),
        value: state,
      }))
    case "botPauseKinds":
      return contactBotPauseKindFilterValues.options.map((kind) => ({
        label: ctx.t(BOT_PAUSE_KIND_LABEL_KEYS[kind]),
        value: kind,
      }))
    case "ctwaConversionTypes":
      return [
        {
          label: ctx.t("condition.fields.ctwaConversionTypes.lead"),
          value: "lead",
        },
        {
          label: ctx.t("condition.fields.ctwaConversionTypes.purchase"),
          value: "purchase",
        },
      ]
    default: {
      const _exhaustive: never = optionSource
      return _exhaustive
    }
  }
}

const identifierFieldsOf = (channel: ChannelType): ContactFilterField[] =>
  contactIdentifierFilterFields.options.filter(
    (field) => CONTACT_IDENTIFIER_FILTERS[field].channel === channel,
  )

// A channel that already has a group of its own keeps it (Instagram); the other
// channels with id fields (WhatsApp ID, BSUID, ...) get one named after them.
// Either way the channel's id fields (from the registry) lead its group.
type ChannelGroupFields = Partial<
  Record<ChannelType, readonly ContactFilterField[]>
>

const CHANNEL_BASE_GROUP_FIELDS: ChannelGroupFields = {
  instagram: [
    "instagramStoryReply",
    "followsBusinessOnInstagram",
    "businessFollowsUserOnInstagram",
    "verifiedAccountOnInstagram",
    "followerCountOnInstagram",
  ],
  // The SMS group predates the SMS channel; `sms` is now also a channel type, so
  // its fields are declared with the channel groups.
  sms: ["phone", "phoneWasVerified", "optedInForSms"],
}

// `sms` is listed last among the channel groups so it does not displace the existing order.
const channelGroupOrder = (): ChannelType[] => [
  ...new Set([
    ...(Object.keys(CHANNEL_BASE_GROUP_FIELDS) as ChannelType[]).filter(
      (channel) => channel !== "sms",
    ),
    ...contactIdentifierFilterFields.options.map(
      (field) => CONTACT_IDENTIFIER_FILTERS[field].channel,
    ),
    "sms" as const,
  ]),
]

const CHANNEL_GROUP_FIELDS: ChannelGroupFields = Object.fromEntries(
  channelGroupOrder().map((channel) => [
    channel,
    [
      ...identifierFieldsOf(channel),
      ...(CHANNEL_BASE_GROUP_FIELDS[channel] ?? []),
    ],
  ]),
)

const BASE_GROUP_FIELDS = {
  opportunity: [
    "hasOpportunity",
    "hasOpenOpportunity",
    "hasWonOpportunity",
    "hasLostOpportunity",
  ],
  analytics: [
    "lastSent",
    "lastDelivered",
    "lastSeen",
    "lastSeenMinutesAgo",
    "lastInteraction",
    "lastInteractionMinutesAgo",
    "firstMessageAt",
    "unreplied",
    "unread",
    "appliedJobs",
    "tags",
    "completedWhatsAppFlows",
    "messengerList",
    "subscribedToDripCampaign",
    "conversationAssigned",
    "entryPointsLinks",
    "sentMessage",
    "keywordsReceived",
    "executedFlow",
    "executedStep",
    "visitedWebPage",
    "visitedWebParam",
    "privateReplyReceived",
    "originatedFromWebPage",
    "originatedFromWebParam",
    "consecutiveAiFailures",
    "questionnaireStarted",
    "questionnaireInProgress",
    "questionnaireFinished",
    "votedOnPoll",
  ],
  facebookInstagramComment: [
    "lastComment",
    "commentedOnPost",
    "orderMarked",
    "commentedDuringLive",
    "reviewRecommendation",
    "reactedOnPost",
    "lastTotalTaggedUsers",
    "lastTotalNewTaggedUsers",
  ],
  broadcastWhatsapp: [
    "broadcastSent",
    "broadcastDelivered",
    "broadcastSeen",
    "broadcastClicked",
    "broadcastFailed",
  ],
  email: [
    "email",
    "emailWasVerified",
    "optedInForEmail",
    "emailSent",
    "emailDelivered",
    "emailOpened",
    "emailClicked",
  ],
  ctwaAds: [
    "fromCtwaAd",
    "fromGoogleAd",
    "fromTiktokAd",
    "clickedAd",
    "clickedAdProvider",
    "originatedFromAd",
    "originatedFromAdProvider",
    "ctwaConversion",
  ],
  systemTime: [
    "isWithinWorkingHours",
    "currentDate",
    "currentTime",
    "currentDayOfMonth",
    "currentDayOfWeek",
    "currentMonth",
  ],
  ecommerce: [
    "bought",
    "boughtItems",
    "totalSpent",
    "numberOfOrders",
    "channelOrderCreated",
    "orderStatus",
    "shoppingCartTotal",
    "shoppingCartSubtotal",
    "shoppingCartIsEmpty",
    "shoppingCartContainsItems",
    "lastSentMessageFailed",
  ],
  systemFields: ["lastUserInput", "lastUserInputType"],
  // Populated dynamically — each coupon topic gets its own FieldConfig with
  // group "topicCoupon" set directly (see couponTopicConfigs below).
  topicCoupon: [],
  // Populated dynamically — each leaderboard gets its own FieldConfig with
  // group "leaderboard" set directly (see leaderboardConfigs below).
  leaderboard: [],
  // Populated dynamically — pipeline-item configs set group "pipeline"
  // directly (see buildPipelineItemConfigs).
  pipeline: [],
  customFields: ["customFields"],
  // Populated dynamically (opt-in only — see `getFieldConfigs`'s
  // `includeBotFields`) — each workspace bot field gets its own FieldConfig
  // with group "botFields" set directly (see botFieldConfigs below). Listed
  // right after `customFields` so the picker renders "Bot Fields" immediately
  // after "Custom Fields" (`Object.keys` iteration order drives render order).
  botFields: [],
} as const satisfies Record<
  Exclude<GroupedContactFilterFieldGroup, ChannelType>,
  readonly ContactFilterField[]
>

// Existing groups keep their order; the channel groups follow `opportunity`.
const { opportunity, ...OTHER_BASE_GROUP_FIELDS } = BASE_GROUP_FIELDS

const CONTACT_FILTER_GROUP_FIELDS: Partial<
  Record<GroupedContactFilterFieldGroup, readonly ContactFilterField[]>
> = {
  opportunity,
  ...CHANNEL_GROUP_FIELDS,
  ...OTHER_BASE_GROUP_FIELDS,
}

/** Picker heading of a group: a channel's own name, else the group's label. */
const getFieldGroupLabelKey = (
  group: GroupedContactFilterFieldGroup,
): string =>
  channelTypes.safeParse(group).success
    ? `fields.${group}.label`
    : `condition.fieldGroups.${group}`

const CONTACT_FILTER_FIELD_GROUPS = Object.keys(
  CONTACT_FILTER_GROUP_FIELDS,
) as GroupedContactFilterFieldGroup[]

const CONTACT_FILTER_GROUP_BY_FIELD = new Map<
  ContactFilterField,
  ContactFilterFieldGroup
>(
  CONTACT_FILTER_FIELD_GROUPS.flatMap((group) =>
    (CONTACT_FILTER_GROUP_FIELDS[group] ?? []).map(
      (field) => [field, group] as const,
    ),
  ),
)

const getContactFilterFieldGroup = (
  field: ContactFilterField,
): ContactFilterFieldGroup =>
  CONTACT_FILTER_GROUP_BY_FIELD.get(field) ?? "contactInfo"

export const getFieldConfigs = ({
  t,
  tagOptions,
  inboxOptions,
  customFields,
  flowVersionOptions,
  broadcastOptions = [],
  sequenceOptions = [],
  pollOptions = [],
  reflinkOptions = [],
  assigneeOptions = [],
  channelPostOptions = [],
  flowNodeOptions = [],
  activityFiltersEnabled = true,
  workingHourOptions = [],
  couponTopicOptions = [],
  leaderboardOptions = [],
  pipelineOptions = [],
  productOptions = [],
  botFields = [],
  includeBotFields = false,
  surface = "contacts",
  filterValueLabels,
}: {
  t: (key: string) => string
  tagOptions: SelectOption[]
  inboxOptions: SelectOption[]
  customFields: CustomFieldFilterOption[]
  flowVersionOptions: SelectOption[]
  broadcastOptions?: SelectOption[]
  sequenceOptions?: SelectOption[]
  /** Workspace polls, the "Voted on the poll" values. */
  pollOptions?: SelectOption[]
  reflinkOptions?: SelectOption[]
  assigneeOptions?: SelectOption[]
  channelPostOptions?: SelectOption[]
  /** `Flow · Node` choices (value `flowId:nodeId`) for the "Executed Step" filter. */
  flowNodeOptions?: SelectOption[]
  /** False when the activity-backed filters are switched off server-side. */
  activityFiltersEnabled?: boolean
  /** Schedules (+ the assigned-agent choice) for the flow-only working-hours field. */
  workingHourOptions?: SelectOption[]
  couponTopicOptions?: SelectOption[]
  /** Workspace leaderboards, each offered as a "Gamification scores" field. */
  leaderboardOptions?: SelectOption[]
  /** Workspace pipelines with stages, each offered as "pipeline item" fields. */
  pipelineOptions?: PipelineOptionsResponse["data"]
  /** Workspace products, for the purchase and cart fields. */
  productOptions?: SelectOption[]
  /** Workspace bot (account) fields — only read when `includeBotFields` is true. */
  botFields?: CustomFieldFilterOption[]
  /**
   * Opt-in: also offers Bot Fields as an "Add Condition" group after Custom
   * Fields. Allowlisted v1 surface only — the flow Condition node's
   * `ContactFilter` (see `flows/react-flow/steps/condition/editor.tsx`).
   * Defaults to false so the ~4 other contact-filter surfaces (contacts
   * list, conversations, broadcasts) never offer/render workspace-level
   * fields alongside per-contact ones.
   */
  includeBotFields?: boolean
  /** Which surface the configs are for; fields limited to another surface are left out. */
  surface?: ContactFilterSurface
  /** Names for the ids the current filter references; `undefined` until loaded. */
  filterValueLabels?: ResolveFilterValueLabelsResponse
}): FieldConfig[] => {
  const channelOptions = getChannelMultiSelectOptions(t)
  const booleanOptions = getBooleanOptions(t)
  // Boolean fields have no option source of their own; attach the shared
  // True/False labels so read-only rows render them translated.
  const booleanOptionsFor = (formField: FormFieldType) =>
    formField === formFieldTypes.enum.boolean ? booleanOptions : undefined
  // Custom and bot fields share the same value-typing; only their id key,
  // name prefix and group differ.
  const toWorkspaceFieldProps = (field: CustomFieldFilterOption) => {
    const formField = convertCustomFieldTypeToConditionType(field.type)
    return {
      customFieldType: field.type,
      label: field.name,
      formField,
      options: booleanOptionsFor(formField),
    }
  }

  const staticConfigs: FieldConfig[] = CONTACT_FILTER_FIELD_DEFINITIONS.filter(
    (def) =>
      isFieldOnSurface(def, surface) &&
      (activityFiltersEnabled || !isContactActivityTrackedField(def.field)),
  ).map((def: ContactFilterFieldDefinition) => {
    const formField = schemaKindToFormField(def.schemaKind)
    const sourceOptions = resolveContactFilterOptions(def.optionSource, {
      t,
      channelOptions,
      inboxOptions,
      tagOptions,
      flowVersionOptions,
      broadcastOptions,
      sequenceOptions,
      pollOptions,
      reflinkOptions,
      assigneeOptions,
      channelPostOptions,
      workingHourOptions,
      flowNodeOptions,
      productOptions,
    })
    // A boolean field with its own option source (yes / no for `is`, the source
    // for `is any of`) names both, but offers only the source's values to pick.
    const hasSetOptions =
      formField === formFieldTypes.enum.boolean && sourceOptions !== undefined
    const options = hasSetOptions
      ? [...booleanOptions, ...sourceOptions]
      : (sourceOptions ?? booleanOptionsFor(formField))
    return {
      name: def.field,
      formField,
      group: getContactFilterFieldGroup(def.field),
      hidden: def.hidden,
      optionSource: def.optionSource,
      options,
      setOptions: hasSetOptions ? sourceOptions : undefined,
      ...exactMatchConfigProps(def.field, t),
      hint:
        def.field === "channelOrderCreated"
          ? t("condition.channelOrderCreatedHint")
          : undefined,
      valueLabels: filterValueLabels
        ? buildFilterValueLabels(def.optionSource, filterValueLabels, options)
        : undefined,
    }
  })

  // Each workspace custom field becomes its own filter field, value-typed by the
  // custom field's type. Encoded as `customField:<id>` so the form/row can map
  // back to a `{ field: "customField", customFieldId }` condition.
  const customFieldConfigs: FieldConfig[] = customFields.map((field) => ({
    ...toWorkspaceFieldProps(field),
    name: `customField:${field.id}`,
    customFieldId: field.id,
    group: "customFields",
  }))

  // Each workspace coupon topic becomes its own filter field (replaces the
  // old static "Coupon issued"/"Coupon usage" pair). Encoded as
  // `couponTopic:<id>` so the form/row can map back to a
  // `{ field: "couponTopic", topicId }` condition.
  const couponTopicConfigs: FieldConfig[] = couponTopicOptions.map((topic) => ({
    name: `couponTopic:${topic.value}`,
    topicId: topic.value,
    label: topic.label,
    formField: formFieldTypes.enum.text,
    group: "topicCoupon",
  }))

  // Each leaderboard becomes its own "Gamification scores" field, encoded as
  // `leaderboardScore:<id>` so the form/row can map back to a
  // `{ field: "leaderboardScore", leaderboardId }` condition.
  const leaderboardConfigs: FieldConfig[] = leaderboardOptions.map(
    (leaderboard) => ({
      name: `leaderboardScore:${leaderboard.value}`,
      leaderboardId: leaderboard.value,
      label: leaderboard.label,
      formField: formFieldTypes.enum.number,
      group: "leaderboard",
    }),
  )

  // Each workspace bot field becomes its own filter field, same shape as a
  // custom-field config (`customFieldType` carries the raw type either way —
  // see the `FieldConfig` doc comment) so the row/dialog UI can reuse the
  // custom-field condition logic unchanged. Opt-in only (`includeBotFields`).
  const botFieldConfigs: FieldConfig[] = includeBotFields
    ? botFields.map((field) => ({
        ...toWorkspaceFieldProps(field),
        name: `botField:${field.id}`,
        botFieldId: field.id,
        group: "botFields",
      }))
    : []

  return [
    ...staticConfigs,
    ...customFieldConfigs,
    ...botFieldConfigs,
    ...couponTopicConfigs,
    ...leaderboardConfigs,
    // The flow Condition step's stored schema drops `attribute`/`pipelineId`,
    // so a pipeline condition could never match there: not offered.
    ...(surface === "flowCondition"
      ? []
      : buildPipelineItemConfigs({
          t,
          pipelines: pipelineOptions,
          stageLabels: filterValueLabels?.pipelineStages,
        })),
  ]
}

/** What `contactId` and the channel id fields add to their config: a name, a sample, free-text values. */
const exactMatchConfigProps = (
  field: ContactFilterField,
  t: (key: string) => string,
): Pick<FieldConfig, "label" | "identifier" | "freeTextValues"> => {
  const exactMatchField = getExactMatchField(field)
  if (!exactMatchField) {
    return {}
  }
  const { identifier } = exactMatchField
  return {
    label: t(identifier?.kind.labelKey ?? "fields.contactId.label"),
    ...(identifier && { identifier: { example: identifier.kind.example } }),
    freeTextValues: true,
  }
}

/** Field preselected when the add-condition dialog opens. */
const DEFAULT_FILTER_FIELD = contactFilterFields.enum.currentChannel

/**
 * The config the add-condition dialog opens on: the current channel when it is
 * offered, otherwise the first pickable field. Retired (hidden) fields are never
 * a default, and neither is a field that merely sits first in the definitions.
 */
export const getDefaultFilterConfig = (
  configs: FieldConfig[],
): FieldConfig | undefined => {
  const pickableConfigs = configs.filter((config) => !config.hidden)
  return (
    pickableConfigs.find((config) => config.name === DEFAULT_FILTER_FIELD) ??
    pickableConfigs[0]
  )
}

export const getFieldOptions = (
  configs: FieldConfig[],
  t: (key: string) => string,
): SelectOption[] => {
  const toOption = (config: FieldConfig): SelectOption => ({
    label: config.label ?? t(`condition.fields.${config.name}`),
    value: config.name,
  })

  // Retired fields stay valid + rendered for existing conditions but are never
  // offered for new ones.
  const pickableConfigs = configs.filter((config) => !config.hidden)

  const contactInfoOptions = pickableConfigs
    .filter((config) => config.group === "contactInfo")
    .map(toOption)

  const groupOptions = (group: GroupedContactFilterFieldGroup) => {
    const children = pickableConfigs
      .filter((config) => config.group === group)
      .map(toOption)

    return children.length > 0
      ? [
          {
            label: t(getFieldGroupLabelKey(group)),
            value: `group-${group}`,
            children,
          },
        ]
      : []
  }

  return [
    ...contactInfoOptions,
    ...CONTACT_FILTER_FIELD_GROUPS.flatMap(groupOptions),
  ]
}

export const getConditionOptions = (
  t: (key: string) => string,
): ConditionOption[] => [
  { value: operatorTypes.enum.eq, label: t("fields.operator.is") },
  { value: operatorTypes.enum.ne, label: t("fields.operator.isNot") },
  { value: operatorTypes.enum.in, label: t("fields.operator.in") },
  { value: operatorTypes.enum.notIn, label: t("fields.operator.notIn") },
  { value: operatorTypes.enum.isEmpty, label: t("fields.operator.isEmpty") },
  {
    value: operatorTypes.enum.isNotEmpty,
    label: t("fields.operator.isNotEmpty"),
  },
  { value: operatorTypes.enum.gt, label: t("fields.operator.gt") },
  { value: operatorTypes.enum.lt, label: t("fields.operator.lt") },
  { value: operatorTypes.enum.gte, label: t("fields.operator.gte") },
  { value: operatorTypes.enum.lte, label: t("fields.operator.lte") },
  { value: operatorTypes.enum.contains, label: t("fields.operator.contains") },
  {
    value: operatorTypes.enum.notContains,
    label: t("fields.operator.notContains"),
  },
  {
    value: operatorTypes.enum.startsWith,
    label: t("fields.operator.startsWith"),
  },
  {
    value: operatorTypes.enum.endsWith,
    label: t("fields.operator.endsWith"),
  },
  {
    value: operatorTypes.enum.isBetween,
    label: t("fields.operator.isBetween"),
  },
  {
    value: operatorTypes.enum.notBetween,
    label: t("fields.operator.notBetween"),
  },
  { value: operatorTypes.enum.used, label: t("fields.operator.used") },
]

const CTWA_RETARGET_SEGMENT_LABEL_KEYS = {
  conversations: "condition.ctwaRetarget.segments.conversations",
  leads: "condition.ctwaRetarget.segments.leads",
  purchases: "condition.ctwaRetarget.segments.purchases",
} as const satisfies Record<CtwaRetargetSegment, string>

/**
 * Read-only chip label for the machine-generated `ctwaRetarget` condition
 * (no operator/value to render — see `contact-filter-condition-row.tsx` /
 * `contact-filter-summary.tsx`). Composed from individually translated parts
 * rather than one ICU-templated string.
 */
export const formatCtwaRetargetChipLabel = (
  condition: Pick<
    CtwaRetargetCondition,
    "segment" | "adId" | "since" | "until"
  >,
  t: (key: string) => string,
): string => {
  const segmentLabel = t(CTWA_RETARGET_SEGMENT_LABEL_KEYS[condition.segment])
  const adPart = condition.adId
    ? `${t("condition.ctwaRetarget.adPrefix")} ${condition.adId}`
    : t("condition.ctwaRetarget.allAds")

  return [segmentLabel, adPart, `${condition.since}–${condition.until}`].join(
    " · ",
  )
}

const SELECTOR_WALL_CLOCK_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?/

/**
 * The clock time an ISO instant reads in its own offset (the workspace's, as
 * the Ads page wrote it), as a UTC `Date`: formatting it in UTC shows exactly
 * that clock time, whatever the viewer's timezone.
 */
const selectorWallClock = (instant: string): Date => {
  const [, year, month, day, hour, minute, second = "0", ms = "0"] =
    SELECTOR_WALL_CLOCK_RE.exec(instant) ?? []
  return new Date(
    Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
      Number(ms.padEnd(3, "0")),
    ),
  )
}

const isMidnight = (date: Date): boolean =>
  date.getUTCHours() === 0 &&
  date.getUTCMinutes() === 0 &&
  date.getUTCSeconds() === 0 &&
  date.getUTCMilliseconds() === 0

/**
 * The selector's range as the viewer reads it: `to` is exclusive, so the
 * last instant shown is `to` minus 1 ms. Whole days show as dates, anything
 * else as dates with times, in `locale`.
 */
export const formatClickedAdSelectorRange = (
  adClick: Pick<ClickedAdSelector, "from" | "to">,
  locale: string,
): string => {
  const start = selectorWallClock(adClick.from)
  const endExclusive = selectorWallClock(adClick.to)
  const wholeDays = isMidnight(start) && isMidnight(endExclusive)
  const options: Intl.DateTimeFormatOptions = wholeDays
    ? { dateStyle: "medium", timeZone: "UTC" }
    : { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }
  return new Intl.DateTimeFormat(locale, options).formatRange(
    start,
    new Date(endExclusive.getTime() - 1),
  )
}

/**
 * Read-only chip label for an exact `clickedAd` condition (`adClick`, built
 * by the Ads page's "see contacts who clicked this ad" link): network, ad
 * key or "Ad unknown" (the Ads report's wording), the click's campaign when
 * set ("Campaign unknown" for none), the inclusive range, then channel and
 * inboxes when narrowed.
 */
export const formatClickedAdSelectorLabel = (
  adClick: ClickedAdSelector,
  t: (key: string, values?: Record<string, number>) => string,
  locale: string,
): string =>
  [
    `${t("condition.fields.clickedAd")}: ${t(`condition.fields.adProviders.${adClick.network}`)}`,
    adClick.adKey ?? t("ads.attributed.row.unknownAd"),
    ...(adClick.campaignId === undefined
      ? []
      : [adClick.campaignId ?? t("ads.attributed.row.unknownCampaign")]),
    formatClickedAdSelectorRange(adClick, locale),
    ...(adClick.channel ? [channelLabel(adClick.channel)] : []),
    ...(adClick.inboxIds
      ? [
          t("condition.clickedAdSelector.inboxCount", {
            count: adClick.inboxIds.length,
          }),
        ]
      : []),
  ].join(" · ")

// Depth-first so grouped sources (e.g. assignee agents/teams under `children`)
// resolve the same as flat ones.
const findOptionLabel = (
  options: SelectOption[],
  value: string,
): string | undefined => {
  for (const option of options) {
    if (option.value === value) {
      return option.label
    }
    const childLabel =
      option.children && findOptionLabel(option.children, value)
    if (childLabel) {
      return childLabel
    }
  }
}

export const formatConditionValueDisplay = (
  value: string | string[] | undefined,
  options?: SelectOption[],
  unknownLabel?: string | ((value: string) => string),
): string => {
  if (value === undefined) {
    return ""
  }
  // With an `unknownLabel` an empty list is a loaded one (everything was
  // deleted), so values still map; otherwise there is nothing to resolve.
  if (!options || (options.length === 0 && unknownLabel === undefined)) {
    return Array.isArray(value) ? value.join(", ") : value
  }

  const resolveUnknown = (optionValue: string) =>
    typeof unknownLabel === "function"
      ? unknownLabel(optionValue)
      : (unknownLabel ?? optionValue)
  const getLabel = (optionValue: string) =>
    findOptionLabel(options, optionValue) ?? resolveUnknown(optionValue)

  if (Array.isArray(value)) {
    return value.map(getLabel).join(", ")
  }

  return getLabel(value)
}

/** Most typed values a row spells out before the rest collapse into "+N more". */
const MAX_LISTED_TEXT_VALUES = 3

const formatTextList = (
  values: string[],
  t: (key: string, params?: Record<string, string>) => string,
): string =>
  values.length <= MAX_LISTED_TEXT_VALUES
    ? values.join(", ")
    : `${values.slice(0, MAX_LISTED_TEXT_VALUES).join(", ")} ${t(
        "condition.moreValues",
        { count: String(values.length - MAX_LISTED_TEXT_VALUES) },
      )}`

/**
 * Value text for a condition row. Uses the looked-up `valueLabels` when the
 * field has them (a value missing there reads "Unknown", or "Deleted (#id)" for
 * activity fields, whose history outlives the flow/keyword/topic it points at);
 * until they load, or for fields that are not id-backed, falls back to the
 * picker `options`.
 */
export const formatFilterConditionValue = (
  value: string | string[] | undefined,
  fieldConfig: FieldConfig | undefined,
  t: (key: string, params?: Record<string, string>) => string,
): string => {
  if (fieldConfig?.freeTextValues && Array.isArray(value)) {
    return formatTextList(value, t)
  }
  if (!fieldConfig?.valueLabels) {
    return formatConditionValueDisplay(value, fieldConfig?.options)
  }
  const unknownLabel = isContactActivityFilterField(fieldConfig.name)
    ? (id: string) => t("condition.deletedValue", { id })
    : t("condition.unknownValue")
  return formatConditionValueDisplay(
    value,
    fieldConfig.valueLabels,
    unknownLabel,
  )
}
