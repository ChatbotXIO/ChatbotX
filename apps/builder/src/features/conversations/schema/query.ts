import {
  canonicalWebPage,
  canonicalWebParam,
} from "@chatbotx.io/business/contact-activity/web-source"
import {
  channelTypes,
  contactActivityAdProviders,
  contactActivityMatches,
  conversationBotCategories,
  conversationSourcePostLiveStates,
  conversationStatuses,
  INBOX_MEMBERSHIP_MAX_IDS,
  type InboxListKind,
  impliedInboxKinds,
  inboxAiStates,
  inboxDateFields,
  inboxListKinds,
  inboxListOrders,
  inboxPostSourceModes,
  inboxPrivateReplyStatuses,
  inboxProviderAiStates,
  inboxReplyStates,
  inboxResolutions,
  inboxSourceRelations,
  inboxTagMatches,
  intelligenceOutcome,
  intelligencePriority,
  isPositiveBigint,
  orderStatuses,
  reviewRecommendationFilters,
} from "@chatbotx.io/database/partials"
import {
  BIGINT_ID_MAX_DIGITS,
  zodBigintAsString,
  zodBigintIdAsString,
} from "@chatbotx.io/utils"
import {
  isThreadControlChannel,
  parseMetaBusinessAgentChannel,
} from "@chatbotx.io/utils/channel"
import { isValidTimezone } from "@chatbotx.io/utils/timezone"
import { z } from "zod"
import { contactFilterRequest } from "@/features/contact-filter/schema"
import { cursorPaginationRequest } from "@/lib/pagination"

/** Most values in one array filter (tags, order statuses, assignees). */
export const MAX_FILTER_VALUES = 50
/** Most inboxes in one `inboxIds`: an agency workspace holds many pages and numbers. */
export const MAX_FILTER_INBOXES = 100
/** Most posts in one `postIds` / `excludePostIds`. */
export const MAX_FILTER_POSTS = 20
/**
 * Most distinct values of an `all` source match: it costs one index probe per
 * value for every candidate conversation, so it stays far below the 50 of `any`.
 */
export const MAX_ALL_MATCH_VALUES = 10

/**
 * Longest date range of `dateField=updated`, and of any range that uses an
 * hour window.
 */
export const MAX_RANGE_DAYS = 92
const MS_PER_DAY = 24 * 60 * 60 * 1000

/** Longest page URL or parameter accepted as sent, before it is canonicalised; the canonical forms are far shorter. */
const MAX_WEBSITE_INPUT_LENGTH = 2000

const ASSIGNEE_ID = new RegExp(
  `^(unassigned|[ut]_\\d{1,${BIGINT_ID_MAX_DIGITS}})$`,
)

/**
 * A repeated query value in any shape a client sends it (`tagIds[0]=a`, a
 * single `tagIds=a`, a JSON array in a body): a real array with duplicates
 * dropped, or absent when empty. Counting distinct values here is what makes
 * "all of these tags" exact.
 */
const toDistinctArray = (value: unknown): unknown => {
  if (value === undefined || value === null || value === "") {
    return
  }
  const items = Array.isArray(value) ? value : [value]
  const distinct = Array.from(new Set(items))
  return distinct.length > 0 ? distinct : undefined
}

const filterArray = <T extends z.ZodType>(item: T, max: number) =>
  z.preprocess(toDistinctArray, z.array(item).max(max).optional())

/**
 * Page URLs or campaign parameters in the form the writers store them: every
 * value is canonicalised, one that cannot be is refused (never dropped), and
 * the result is deduplicated again because two spellings can share one
 * canonical value.
 */
const canonicalArray = (
  canonicalise: (raw: string) => string | undefined,
  message: string,
) =>
  z.preprocess(
    toDistinctArray,
    z
      .array(
        z
          .string()
          .max(MAX_WEBSITE_INPUT_LENGTH, {
            message: `Each value is at most ${MAX_WEBSITE_INPUT_LENGTH} characters as sent.`,
          })
          .transform((raw, ctx) => {
            const value = canonicalise(raw)
            if (value === undefined) {
              ctx.addIssue({ code: "custom", message })
              return z.NEVER
            }
            return value
          }),
      )
      .max(MAX_FILTER_VALUES)
      .transform((values) => Array.from(new Set(values)))
      .optional(),
  )

/** `true` / `false` as a query string or a body boolean. */
const filterBoolean = z.preprocess((value) => {
  if (value === "true") {
    return true
  }
  if (value === "false") {
    return false
  }
  return value
}, z.boolean().optional())

/** A whole number as a query string or a body number. */
const filterHour = z.preprocess(
  (value) =>
    typeof value === "string" && value !== "" ? Number(value) : value,
  z.number().int().min(0).max(24).optional(),
)

/**
 * An instant: a `Date` (the private RPC sends one) or an ISO 8601 date-time
 * with `Z` or a UTC offset. A value without an offset would be read in the
 * server's timezone, so it is refused.
 */
const filterInstant = z.union([
  z.date(),
  z.iso.datetime({ offset: true }).pipe(z.coerce.date()),
])

/** The conversation-list filters added after the original ones; shared by the public and private lists. */
export const inboxFilterShape = {
  intelligenceOutcomes: filterArray(intelligenceOutcome, 7).describe(
    "Match any latest analysis outcome; combined with other filter groups",
  ),
  intelligencePriorities: filterArray(intelligencePriority, 5).describe(
    "Match any latest analysis attention priority",
  ),
  needsAttention: z
    .boolean()
    .optional()
    .describe("Only source-valid latest analyses needing attention"),
  kind: inboxListKinds
    .optional()
    .describe(
      "`direct` = chats and email threads, `comment` = post comment threads, `review` = page reviews (recommendations) and the comment threads under them (see `reviews.list`). Omit for all.",
    ),
  recommendation: reviewRecommendationFilters
    .optional()
    .describe(
      "Only the review threads whose review is `positive` (recommends), `negative` (does not recommend) or `unknown` (the recommendation was not received). Limits the list to review conversations.",
    ),
  replyState: inboxReplyStates
    .optional()
    .describe(
      "`unreplied` = the customer wrote and no human reply (a member from the inbox, including a flow sent from the inbox, or the business's own native app on the channel), API call or system message (an order confirmation) has answered since; automated bot/flow messages, Meta AI and third-party app echoes do not count. `readNoReply` = unreplied, and a member already opened it.",
    ),
  order: inboxListOrders
    .optional()
    .describe(
      "`recentActivity` (default) = newest activity first. `waitingLongest` = the customer whose latest message has waited longest; writing again moves them back. Requires `replyState`.",
    ),
  resolution: inboxResolutions
    .optional()
    .describe(
      "`open` (default) = not archived, `closed` = archived, `all` = both.",
    ),
  inboxIds: filterArray(zodBigintIdAsString(), MAX_FILTER_INBOXES).describe(
    "Only conversations whose contact talks to the business through any of these inboxes (up to 100; a connected page, number or account). With `channel`, the inbox must also be of that channel. Inbox ids from `inboxes.list`.",
  ),
  tagIds: filterArray(zodBigintIdAsString(), MAX_FILTER_VALUES).describe(
    "Only conversations whose contact has these tags (all of them unless `tagMatch=any`). Tag ids from `tags.list`.",
  ),
  tagMatch: inboxTagMatches
    .optional()
    .describe(
      "With `tagIds`: `all` (default) needs every tag, `any` needs at least one.",
    ),
  excludeTagIds: filterArray(zodBigintIdAsString(), MAX_FILTER_VALUES).describe(
    "Skip conversations whose contact has any of these tags. Tag ids from `tags.list`.",
  ),
  untagged: filterBoolean.describe(
    "`true` = only conversations whose contact has no tag. Cannot be combined with `tagIds`.",
  ),
  assignedIds: filterArray(
    z.string().regex(ASSIGNEE_ID),
    MAX_FILTER_VALUES,
  ).describe(
    "Conversations assigned to any of these: `u_<userId>` (`userId` from `workspaceMembers.list`), `t_<teamId>` (id from `inboxTeams.list`) or `unassigned`.",
  ),
  hasOrder: filterBoolean.describe(
    "`true` = only conversations with an order linked to them, `false` = only those without one.",
  ),
  orderStatuses: filterArray(orderStatuses, MAX_FILTER_VALUES).describe(
    "Only conversations with a linked order in one of these statuses.",
  ),
  excludeOrderStatuses: filterArray(orderStatuses, MAX_FILTER_VALUES).describe(
    "Skip conversations with a linked order in one of these statuses. Used alone it still keeps conversations that have no order.",
  ),
  postIds: filterArray(zodBigintIdAsString(), MAX_FILTER_POSTS).describe(
    "Only comment threads under these posts (up to 20); limits the list to comment conversations. With `postSourceMode=privateReplyDm`: only the direct conversations of customers who received a private reply from one of these posts. Post ids from `channelPostManagement.list`.",
  ),
  excludePostIds: filterArray(zodBigintIdAsString(), MAX_FILTER_POSTS).describe(
    "Skip comment threads under these posts (up to 20); limits the list to comment conversations, so direct conversations are not listed. Post ids from `channelPostManagement.list`.",
  ),
  postSourceMode: inboxPostSourceModes
    .optional()
    .describe(
      "Where the post filters look. `commentThread` (default) = the post's comment threads; like every post filter it limits the list to comment conversations. `privateReplyDm` = the direct conversation of a customer who received a private reply from one of `postIds` (needs `postIds`; `excludePostIds` is not allowed); it limits the list to direct conversations and matches only what was recorded since private replies began to be tracked.",
    ),
  adIds: filterArray(
    z
      .string()
      .refine(isPositiveBigint, { message: "Ad ids are positive integers." }),
    MAX_FILTER_VALUES,
  ).describe(
    "Direct conversations of customers who came from these ads (up to 50 ad ids from `ads.listReferralAds`; an id nobody came from simply matches nothing). Limits the list to direct conversations. Cannot be combined with `adProviders`. Only covers ads seen since ad tracking began.",
  ),
  adProviders: filterArray(
    contactActivityAdProviders,
    MAX_FILTER_VALUES,
  ).describe(
    "Direct conversations of customers who came from ads of these platforms (`meta`, `google`). Limits the list to direct conversations. Cannot be combined with `adIds`. Only covers ad platforms recorded since platform tracking began.",
  ),
  adMatch: contactActivityMatches
    .optional()
    .describe(
      "With `adIds` or `adProviders`: `any` (default) = the customer came from at least one of them, `all` = from every one (at most 10 values).",
    ),
  adRelation: inboxSourceRelations
    .optional()
    .describe(
      "With `adIds` or `adProviders`: `touch` (default) = the customer came across the ad at any time, `origin` = the ad is where the customer first came from.",
    ),
  websiteUrls: canonicalArray(
    canonicalWebPage,
    "`websiteUrls` must be http or https page URLs of at most 400 bytes once the query string and fragment are removed.",
  ).describe(
    "Direct conversations of customers who visited these web pages (up to 50 URLs, `conversations.listWebsiteSources` lists the pages that exist). A URL is reduced to scheme, host and path (query string, fragment and default port dropped, host in lower case). A page nobody visited matches nothing. Limits the list to direct conversations. Only covers pages recorded since web tracking began.",
  ),
  websiteParams: canonicalArray(
    canonicalWebParam,
    "`websiteParams` must be `name=value` with a name of utm_source, utm_medium, utm_campaign, utm_content, utm_term or ref, and a non-empty value of at most 200 bytes.",
  ).describe(
    "Direct conversations of customers who arrived with these campaign parameters, as `name=value` (name one of `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `ref`; up to 50; `conversations.listWebsiteSources` lists the ones that exist). The value is the decoded one, as `conversations.listWebsiteSources` returns it (`utm_campaign=spring sale`, not `spring%20sale` or `spring+sale`); one that is spelled differently matches nothing. Limits the list to direct conversations. Only covers parameters recorded since web tracking began.",
  ),
  websiteMatch: contactActivityMatches
    .optional()
    .describe(
      "With `websiteUrls` and `websiteParams`: `any` (default) = the customer matches at least one of the pages and parameters together, `all` = every page and every parameter (at most 10 values in all).",
    ),
  websiteRelation: inboxSourceRelations
    .optional()
    .describe(
      "With `websiteUrls` or `websiteParams`: `touch` (default) = the customer visited the page or arrived with the parameter at any time, `origin` = it is where the customer first came from.",
    ),
  hasPhone: filterBoolean.describe(
    "Filter by the conversation contact's current phone field. `true`: `Contact.phoneNumber` is neither null nor an empty string; `false`: it is null or empty. Applies to every conversation kind and age. Omit for no phone restriction. Ignored when the caller may not see email and phone.",
  ),
  hasEmail: filterBoolean.describe(
    "Filter by the conversation contact's current email field. `true`: `Contact.email` is neither null nor an empty string; `false`: it is null or empty. This tests that the field holds a value, not that it is a valid address: a webchat guest's identifier stored in the field counts as present. Applies to every conversation kind and age. Omit for no email restriction. Ignored when the caller may not see email and phone.",
  ),
  orderMarked: filterBoolean.describe(
    "Comment conversations only (limits the list to them). `true` = a member marked the conversation as an order, `false` = not marked.",
  ),
  privateReplyStatus: inboxPrivateReplyStatuses
    .optional()
    .describe(
      "Comment conversations only (limits the list to them). `sent` = a private reply to the commenter was attempted and not proven undelivered, `notSent` = none was attempted, or the attempt was proven undelivered. Conversations from before private replies were recorded and privately messaged earlier also count as `notSent`; this is harmless because a comment can be privately replied to only once, within 7 days.",
    ),
  postLiveState: conversationSourcePostLiveStates
    .optional()
    .describe(
      "Comment conversations only (limits the list to them). `live` = the comment was made on a livestream, `notLive` = on an ordinary post. A conversation whose state was never observed matches neither value.",
    ),
  aiState: inboxAiStates
    .optional()
    .describe(
      "Direct conversations only (limits the list to them). `handling` = the bot is answering (or its pause has lapsed), `paused` = the bot is paused for any reason (`turnedOff` or `handedOver`), `turnedOff` = a member switched it off, a member's reply paused it, or it was paused before reasons were recorded, `handedOver` = a flow, trigger, AI hand-off or thread control passed the conversation to a human. Cannot be combined with `botCategory` or `botEnabled`.",
    ),
  providerAiState: inboxProviderAiStates
    .optional()
    .describe(
      "Filters direct chat threads by the channel provider's business AI routing. `handling` selects unexpired, confirmed AI ownership. `turnedOff` selects threads recovered after the provider's AI was confirmed disabled (only on channels where the provider's AI can be switched off). `handedOver` selects threads the AI handed back to this application. Unknown and expired routing states match none. Matches any related supported contact inbox within the selected `channel`; a channel without conversation routing is rejected. Limits the list to direct conversations. This filter is independent of local bot automation: it combines with `aiState`, `botCategory` and `botEnabled` (AND). Omit for all.",
    ),
  dateField: inboxDateFields
    .optional()
    .describe(
      "Which date `from` and `to` filter. `created` = the customer's first message (conversations without a recorded first message never match). `updated` = a new message, an archive / reopen / assignment change, or a tag change on the contact (the range can span at most 92 days). Needs `from` and `to`.",
    ),
  from: filterInstant
    .optional()
    .describe(
      "Start of the date range, inclusive: an ISO 8601 date-time with `Z` or a UTC offset, e.g. `2026-12-01T00:00:00+07:00`. Needs `dateField` and `to`.",
    ),
  to: filterInstant
    .optional()
    .describe(
      "End of the date range, exclusive: an ISO 8601 date-time with `Z` or a UTC offset. Needs `dateField` and `from`. The range can span at most 92 days with `dateField=updated` or with an hour window.",
    ),
  hourFrom: filterHour.describe(
    "Hour of the day (0-24) the window starts at, inclusive, in `timezone`. With `hourTo` and `timezone`, only dates inside the window count; with `dateField=updated` a conversation matches when one of its updated dates is inside both the range and the window. The window does not cross midnight.",
  ),
  hourTo: filterHour.describe(
    "Hour of the day (0-24) the window ends at, exclusive. Must be greater than `hourFrom`. With a window the range can span at most 92 days.",
  ),
  timezone: z
    .string()
    .refine(isValidTimezone, {
      message:
        "`timezone` must be an IANA timezone name such as `Asia/Ho_Chi_Minh`.",
    })
    .optional()
    .describe(
      "IANA timezone the hour window is read in. Required with `hourFrom` and `hourTo`.",
    ),
}

/** The fields the cross-field rules read, including the older ones that interact with the new filters. */
export type InboxFilterInput = z.infer<z.ZodObject<typeof inboxFilterShape>> & {
  tags?: z.infer<typeof conversationStatuses>[]
  assignedId?: string | null
  botCategory?: z.infer<typeof conversationBotCategories>
  botEnabled?: boolean | null
  channel?: z.infer<typeof channelTypes>
}

type InboxFilterRule = {
  /** The field the error is reported on. */
  path: keyof InboxFilterInput
  message: string
  /** True when the combination is not allowed. */
  violated: (input: InboxFilterInput) => boolean
}

const overlaps = (a?: readonly string[], b?: readonly string[]): boolean =>
  a !== undefined && b !== undefined && a.some((value) => b.includes(value))

export const isPrivateReplyDm = (
  input: Pick<InboxFilterInput, "postSourceMode">,
): boolean => input.postSourceMode === "privateReplyDm"

export const hasAdFilter = (
  input: Pick<InboxFilterInput, "adIds" | "adProviders">,
): boolean => input.adIds !== undefined || input.adProviders !== undefined

export const hasWebsiteFilter = (
  input: Pick<InboxFilterInput, "websiteUrls" | "websiteParams">,
): boolean =>
  input.websiteUrls !== undefined || input.websiteParams !== undefined

const adValueCount = (input: InboxFilterInput): number =>
  (input.adIds ?? input.adProviders)?.length ?? 0

/** Pages and parameters are one set of website values. */
const websiteValueCount = (input: InboxFilterInput): number =>
  (input.websiteUrls?.length ?? 0) + (input.websiteParams?.length ?? 0)

const hasHourWindowField = (input: InboxFilterInput): boolean =>
  input.hourFrom !== undefined ||
  input.hourTo !== undefined ||
  input.timezone !== undefined

/** `botCategory=all` and a null `botEnabled` restrict nothing, so they do not conflict with `aiState`. */
const restrictsBot = (input: InboxFilterInput): boolean =>
  (input.botCategory !== undefined && input.botCategory !== "all") ||
  (input.botEnabled !== undefined && input.botEnabled !== null)

/**
 * Where `providerAiState` can be asked: channels with conversation routing, and
 * for `turnedOff` only those whose agent-off recovery records the reason (the
 * Meta Business Agent channels). Both the list's 422 rules and the toolbar's
 * request builder read this one table, so the toolbar can never send a
 * combination the list refuses.
 */
const PROVIDER_AI_CHANNEL_RULES: readonly InboxFilterRule[] = [
  {
    path: "channel",
    message:
      "`providerAiState` only applies to channels with conversation routing, so `channel` must be one of them or omitted.",
    violated: (i) =>
      i.providerAiState !== undefined &&
      hasRestrictedChannel(i) &&
      !isThreadControlChannel(i.channel),
  },
  {
    path: "providerAiState",
    message:
      "`providerAiState=turnedOff` only applies to channels where the provider's AI can be switched off and the thread taken back, so `channel` must be one of them or omitted.",
    violated: (i) =>
      i.providerAiState === "turnedOff" &&
      hasRestrictedChannel(i) &&
      parseMetaBusinessAgentChannel(i.channel) === null,
  },
]

/** A concrete channel was asked for (`omnichannel` restricts nothing). */
export const hasRestrictedChannel = (
  input: Pick<InboxFilterInput, "channel">,
): boolean =>
  input.channel !== undefined && input.channel !== channelTypes.enum.omnichannel

/** Whether `providerAiState` cannot be asked with this `channel` (the 422 the list would answer). */
export const hasProviderAiChannelConflict = (
  input: Pick<InboxFilterInput, "providerAiState" | "channel">,
): boolean => PROVIDER_AI_CHANNEL_RULES.some((rule) => rule.violated(input))

/**
 * What each kind of conversation is limited by, as the rule messages name it.
 * The implication itself is `impliedInboxKinds`, shared with the list query.
 */
const KIND_FILTER_NAMES: Record<InboxListKind, string> = {
  comment:
    "`postIds` (not with `postSourceMode=privateReplyDm`), `excludePostIds`, `postSourceMode=commentThread`, `orderMarked`, `privateReplyStatus`, `postLiveState`",
  direct:
    "`aiState`, `providerAiState`, `postSourceMode=privateReplyDm`, `adIds`, `adProviders`, `websiteUrls`, `websiteParams`",
  review: "`recommendation`",
}

/** From the weakest to the strongest: a conflict is reported on the stronger kind's own filter. */
const KIND_STRENGTH: readonly InboxListKind[] = ["comment", "direct", "review"]

/** The filters that name one kind alone; a comment filter is the common default and has none. */
const KIND_OWNED_FILTERS = [
  { path: "aiState", kind: "direct" },
  { path: "providerAiState", kind: "direct" },
  { path: "postSourceMode", kind: "direct" },
  { path: "adIds", kind: "direct" },
  { path: "adProviders", kind: "direct" },
  { path: "websiteUrls", kind: "direct" },
  { path: "websiteParams", kind: "direct" },
  { path: "recommendation", kind: "review" },
] as const satisfies readonly {
  path: keyof InboxFilterInput
  kind: InboxListKind
}[]

/**
 * Two ways a kind can disagree: `kind` names another kind than a filter
 * implies (reported on `kind`), or two filters imply different kinds
 * (reported on the filter of the stronger kind, so a direct-only filter next
 * to a comment-only one is refused on the direct-only one).
 */
const KIND_RULES: readonly InboxFilterRule[] = [
  ...inboxListKinds.options.map(
    (kind): InboxFilterRule => ({
      path: "kind",
      message: `${KIND_FILTER_NAMES[kind]} only apply to ${kind} conversations, so \`kind\` must be \`${kind}\`.`,
      violated: (i) =>
        i.kind !== undefined &&
        i.kind !== kind &&
        impliedInboxKinds(i).has(kind),
    }),
  ),
  ...KIND_OWNED_FILTERS.map(
    ({ path, kind }): InboxFilterRule => ({
      path,
      message: `\`${path}\` only applies to ${kind} conversations and cannot be combined with the filters of another kind: ${KIND_STRENGTH.slice(
        0,
        KIND_STRENGTH.indexOf(kind),
      )
        .map((other) => `${other}-only (${KIND_FILTER_NAMES[other]})`)
        .join(", ")}.`,
      violated: (i) => {
        const own = impliedInboxKinds({ [path]: i[path] })
        if (!own.has(kind)) {
          return false
        }
        const all = impliedInboxKinds(i)
        return KIND_STRENGTH.slice(0, KIND_STRENGTH.indexOf(kind)).some(
          (weaker) => all.has(weaker),
        )
      },
    }),
  ),
]

const INBOX_FILTER_RULES: readonly InboxFilterRule[] = [
  {
    path: "excludeTagIds",
    message: "A tag cannot be in both `tagIds` and `excludeTagIds`.",
    violated: (i) => overlaps(i.tagIds, i.excludeTagIds),
  },
  {
    path: "excludePostIds",
    message: "A post cannot be in both `postIds` and `excludePostIds`.",
    violated: (i) => overlaps(i.postIds, i.excludePostIds),
  },
  {
    path: "excludeOrderStatuses",
    message:
      "A status cannot be in both `orderStatuses` and `excludeOrderStatuses`.",
    violated: (i) => overlaps(i.orderStatuses, i.excludeOrderStatuses),
  },
  {
    path: "untagged",
    message: "`untagged` cannot be combined with `tagIds`.",
    violated: (i) => i.untagged === true && i.tagIds !== undefined,
  },
  {
    path: "tagMatch",
    message: "`tagMatch` needs `tagIds`.",
    violated: (i) => i.tagMatch !== undefined && i.tagIds === undefined,
  },
  {
    path: "hasOrder",
    message: "`hasOrder=false` cannot be combined with `orderStatuses`.",
    violated: (i) => i.hasOrder === false && i.orderStatuses !== undefined,
  },
  {
    path: "resolution",
    message:
      '`resolution` must be `closed` (or omitted) when `tags` contains "archived".',
    violated: (i) =>
      (i.resolution === "open" || i.resolution === "all") &&
      i.tags?.includes("archived") === true,
  },
  {
    path: "assignedIds",
    message: "Use either `assignedId` or `assignedIds`, not both.",
    violated: (i) => i.assignedId !== undefined && i.assignedIds !== undefined,
  },
  {
    path: "order",
    message: "`order=waitingLongest` needs `replyState`.",
    violated: (i) => i.order === "waitingLongest" && i.replyState === undefined,
  },
  {
    path: "aiState",
    message: "`aiState` cannot be combined with `botCategory` or `botEnabled`.",
    violated: (i) => i.aiState !== undefined && restrictsBot(i),
  },
  ...PROVIDER_AI_CHANNEL_RULES,
  {
    path: "adProviders",
    message: "Use either `adIds` or `adProviders`, not both.",
    violated: (i) => i.adIds !== undefined && i.adProviders !== undefined,
  },
  {
    path: "adMatch",
    message: "`adMatch` needs `adIds` or `adProviders`.",
    violated: (i) => i.adMatch !== undefined && !hasAdFilter(i),
  },
  {
    path: "adRelation",
    message: "`adRelation` needs `adIds` or `adProviders`.",
    violated: (i) => i.adRelation !== undefined && !hasAdFilter(i),
  },
  {
    path: "websiteMatch",
    message: "`websiteMatch` needs `websiteUrls` or `websiteParams`.",
    violated: (i) => i.websiteMatch !== undefined && !hasWebsiteFilter(i),
  },
  {
    path: "websiteRelation",
    message: "`websiteRelation` needs `websiteUrls` or `websiteParams`.",
    violated: (i) => i.websiteRelation !== undefined && !hasWebsiteFilter(i),
  },
  {
    path: "adMatch",
    message: `\`adMatch=all\` takes at most ${MAX_ALL_MATCH_VALUES} distinct values.`,
    violated: (i) =>
      i.adMatch === "all" && adValueCount(i) > MAX_ALL_MATCH_VALUES,
  },
  {
    path: "websiteMatch",
    message: `\`websiteMatch=all\` takes at most ${MAX_ALL_MATCH_VALUES} distinct values in \`websiteUrls\` and \`websiteParams\` together.`,
    violated: (i) =>
      i.websiteMatch === "all" && websiteValueCount(i) > MAX_ALL_MATCH_VALUES,
  },
  {
    path: "postSourceMode",
    message: "`postSourceMode=privateReplyDm` needs `postIds`.",
    violated: (i) => isPrivateReplyDm(i) && i.postIds === undefined,
  },
  {
    path: "excludePostIds",
    message:
      "`excludePostIds` skips comment threads and cannot be combined with `postSourceMode=privateReplyDm`.",
    violated: (i) => isPrivateReplyDm(i) && i.excludePostIds !== undefined,
  },
  ...KIND_RULES,
  {
    path: "dateField",
    message: "`dateField`, `from` and `to` must be sent together.",
    violated: (i) => {
      const present = [i.dateField, i.from, i.to].filter(
        (value) => value !== undefined,
      )
      return present.length > 0 && present.length < 3
    },
  },
  {
    path: "from",
    message: "`from` must be before `to`.",
    violated: (i) =>
      i.from !== undefined &&
      i.to !== undefined &&
      i.from.getTime() >= i.to.getTime(),
  },
  {
    path: "hourFrom",
    message: "`hourFrom`, `hourTo` and `timezone` must be sent together.",
    violated: (i) =>
      hasHourWindowField(i) &&
      (i.hourFrom === undefined ||
        i.hourTo === undefined ||
        i.timezone === undefined),
  },
  {
    path: "hourFrom",
    message: "`hourFrom` and `hourTo` need `dateField`, `from` and `to`.",
    violated: (i) =>
      hasHourWindowField(i) &&
      (i.dateField === undefined || i.from === undefined || i.to === undefined),
  },
  {
    path: "hourTo",
    message: "`hourFrom` must be less than `hourTo`.",
    violated: (i) =>
      i.hourFrom !== undefined &&
      i.hourTo !== undefined &&
      i.hourFrom >= i.hourTo,
  },
  {
    path: "to",
    message: `With \`dateField=updated\` or an hour window the range can span at most ${MAX_RANGE_DAYS} days.`,
    violated: (i) =>
      (i.dateField === "updated" || hasHourWindowField(i)) &&
      i.from !== undefined &&
      i.to !== undefined &&
      i.to.getTime() - i.from.getTime() > MAX_RANGE_DAYS * MS_PER_DAY,
  },
]

/** The rules a combination of filters breaks; empty when it is allowed. */
export const inboxFilterViolations = (
  input: InboxFilterInput,
): InboxFilterRule[] =>
  INBOX_FILTER_RULES.filter((rule) => rule.violated(input))

/** The structural and cross-field rules of the conversation list, applied by both the public and private schemas. */
export const refineInboxFilters = (
  input: InboxFilterInput,
  ctx: z.RefinementCtx,
): void => {
  for (const rule of inboxFilterViolations(input)) {
    ctx.addIssue({
      code: "custom",
      message: rule.message,
      path: [rule.path],
    })
  }
}

/** Most conversations one list page returns. */
export const CONVERSATION_LIST_MAX_PER_PAGE = 500

/** Cursor paging; `sort` is a leftover of the shared paging schema that the inbox ignores. */
export const conversationCursorPaging = {
  ...cursorPaginationRequest.shape,
  // Bounded like every public list: an unbounded page would let one request
  // read (and build the rows of) any number of conversations.
  perPage: z.coerce
    .number()
    .int()
    .min(1)
    .max(CONVERSATION_LIST_MAX_PER_PAGE)
    .nullish()
    .describe(
      `Number of items per page, up to ${CONVERSATION_LIST_MAX_PER_PAGE}.`,
    ),
  sort: cursorPaginationRequest.shape.sort.describe(
    "Deprecated: accepted and ignored. Use `order` to choose the ordering.",
  ),
}

/** The filter fields of the conversation list; the cursor paging is added by the list itself. */
const conversationListFilterShape = {
  workspaceId: zodBigintAsString(),
  botCategory: conversationBotCategories.optional(),
  assignedId: z.string().nullable().optional(),
  channel: z.union([channelTypes]).optional(),
  status: z.array(conversationStatuses).optional(),
  keyword: z.string().max(200).optional(),
  botEnabled: z.boolean().nullish(),
  tags: z.array(conversationStatuses).optional(),
  contactFilter: contactFilterRequest.shape.contactFilter.optional(),
  ...inboxFilterShape,
}

export const listConversationsRequest = z
  .object({
    ...conversationListFilterShape,
    ...conversationCursorPaging,
  })
  .superRefine(refineInboxFilters)
export type ListConversationsRequest = z.infer<typeof listConversationsRequest>

/**
 * The builder's check of which loaded rows still belong to a filtered list:
 * the list's own filters plus the conversations to ask about. Internal UI
 * plumbing; every filter itself is public through `conversations.list`.
 */
export const recheckConversationMembershipRequest = z
  .object({
    ...conversationListFilterShape,
    conversationIds: z
      .array(zodBigintIdAsString())
      .min(1)
      .max(INBOX_MEMBERSHIP_MAX_IDS),
  })
  .superRefine(refineInboxFilters)

export type PostDetails = {
  text?: string
  picture?: string
  from?: { id: string; name: string }
  /**
   * Absent when the channel cannot tell us when the post was published —
   * TikTok's caption and timestamp sit behind a scope the app does not hold, so
   * its card carries the author and the link and nothing else.
   */
  createdAt?: string
  link?: string
}

/**
 * The channels whose comment conversations can describe the post they sit on.
 *
 * Shared by the client (which skips the request entirely for anything else) and
 * `getPostDetailsQuery` (which rejects it), so the two cannot drift — before
 * this existed, an unlisted channel fell through to the Messenger branch and
 * asked the Graph API about an id it had never issued.
 */
const POST_DETAILS_CHANNELS = [
  "messenger",
  "instagram",
  "threads",
  "tiktok",
] as const

type PostDetailsChannel = (typeof POST_DETAILS_CHANNELS)[number]

export function supportsPostDetails(
  channel: string | undefined,
): channel is PostDetailsChannel {
  return POST_DETAILS_CHANNELS.includes(channel as PostDetailsChannel)
}
