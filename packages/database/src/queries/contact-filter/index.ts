import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import {
  CONTACT_ID_OPERATOR_SHAPES,
  exceedsExactMatchLimits,
  stringValues,
  valueShapeOf,
} from "@chatbotx.io/utils/contact-filter-value-format"
import {
  isContactIdentifierFilterField,
  normalizeContactId,
} from "@chatbotx.io/utils/contact-identifier"
import { normalizeForMatch } from "@chatbotx.io/utils/normalize-for-match"
import { type AnyColumn, inArray, type SQL, sql } from "drizzle-orm"
import {
  contactNamesMatch,
  contactPhoneMatches,
  contactSearchWords,
  normalizeContactSearchKeyword,
} from "../../contact-search-expressions"
import { operatorTypes, profileSnapshotFilterChannels } from "../../partials"
import { isContactActivityFilterField } from "../../partials/contact-activity"
import { relationsFilterToSQL } from "../../relations-filter"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  couponModel,
  orderItemModel,
  questionnaireModel,
  questionnaireSubmissionModel,
} from "../../schema"
import { escapeLikePattern, isBigintId, likeContains } from "../../utils"
import { isBotPausedSql, isCommentConversationSql } from "../conversation"
import { buildBotFieldWhere } from "./bot-field-predicates"
import { buildCommentedOnPostWhere } from "./commented-on-post"
import {
  boughtItemExists,
  buildCartContainsWhere,
  buildCartIsEmptyWhere,
  buildCartValueWhere,
  buildLastPurchaseWhere,
  buildOrderNumberWhere,
  buildOrderStatusWhere,
} from "./commerce"
import {
  buildContactActivityWhere,
  buildLastDeliveredWhere,
  buildSentMessageWhere,
} from "./contact-activity"
import {
  buildContactIdentifierWhere,
  matchesNobody,
} from "./contact-identifier"
import { buildContinentWhere } from "./continent"
import { parseConversationAssigneeValues } from "./conversation-assignee"
import {
  buildBotPauseKindWhere,
  buildBotResumesAtWhere,
  buildBotStateWhere,
  buildFirstMessageAtWhere,
  buildReviewRecommendationWhere,
} from "./conversation-state"
import {
  buildCtwaSegmentContactExists,
  type CtwaSegmentPredicateInput,
  ctwaRetargetDateRange,
  ctwaRetargetSegments,
} from "./ctwa-retarget"
import { buildCustomFieldWhere } from "./custom-field-predicates"
import {
  contactInboxExists,
  contactSourceIdMatches,
  existsWhere,
  joinTableExists,
} from "./exists"
import { buildLeaderboardScoreWhere } from "./leaderboard-score"
import { isPhoneLikeKeyword, phoneSearchNeedle } from "./phone-search-needle"
import { buildPipelineItemConditionWhere } from "./pipeline-item"
import {
  buildBooleanColumn,
  buildBooleanFromTimestamp,
  buildColumnWhere,
  buildContactInboxTriStateBooleanWhere,
  buildDateColumnWhere,
  buildExistingContactWhere,
  buildExistsBooleanWhere,
  buildHasContactInfoWhere,
  buildLastCommentWhere,
  buildLatestContactInboxDateWhere,
  buildLatestContactInboxMinutesAgoWhere,
  buildLatestContactInboxNumberWhere,
  buildLatestContactInboxTextWhere,
  buildMinutesAgoWhere,
  contactInboxInteractedWithin24hSQL as buildRecentInteractionPredicate,
} from "./predicates"
import { buildRelationSetWhere } from "./relation-sets"
import { resolveFilterTimezone } from "./timezone"
import type {
  ContactWhere,
  ContactFilterConditionInput as FilterConditionInput,
  ContactFilterCriteriaInput as FilterCriteriaInput,
  ContactWhereInput as FilterWhereInput,
  RawTable,
} from "./types"
import { buildIsWithinWorkingHoursWhere } from "./working-hours-predicates"

export {
  buildContactActivityExistsSql,
  isContactActivityFiltersEnabled,
} from "./contact-activity"
export {
  parseConversationAssigneeValues,
  UNASSIGNED_ASSIGNEE_VALUE,
} from "./conversation-assignee"
export {
  buildCtwaSegmentContactExists,
  buildCtwaSegmentPredicate,
  type CtwaRetargetSegment,
  type CtwaSegmentPredicateInput,
  ctwaRetargetDateRange,
  ctwaRetargetSegments,
} from "./ctwa-retarget"
export {
  contactFilterUsesField,
  EMAIL_PHONE_FILTER_FIELDS,
  pruneContactFilterFields,
  pruneEmailPhoneFilterConditions,
  usesRestrictedFields,
} from "./permission"
export {
  buildContactInboxScopeWhere,
  buildContactInfoPresenceWhere,
  type ContactInboxScope,
  contactInboxHasDmSQL,
  contactInboxInteractedWithin24hSQL,
} from "./predicates"
export {
  DEFAULT_FILTER_TIMEZONE,
  filterValueToUtcDayEndIso,
  filterValueToUtcDayStartIso,
  filterValueToUtcIso,
  resolveFilterTimezone,
} from "./timezone"
export type {
  ContactFilterConditionInput,
  ContactFilterCriteriaInput,
  ContactWhereInput,
} from "./types"
export {
  DATETIME_VALUE_PATTERN,
  isValidDateTimeFilterValue,
  NUMERIC_VALUE_PATTERN,
  valueContainsVariablePlaceholder,
} from "./value-format"

import {
  anyChannelAdConversationPredicate,
  tiktokAdConversationPredicate,
} from "../ad-referral"
import { googleClickPredicate } from "../google-click"
import { buildClickedAdSelectorWhere } from "./clicked-ad"

const hasWhereParts = (where: ContactWhere): boolean =>
  Object.keys(where).length > 0

/**
 * Channels the `ctwaRetarget` condition's optional `channel` narrowing
 * accepts — the subset of `AdsConversionChannel` that has per-contact
 * `ContactInbox`/`AdsConversionEvent` rows (`buildCtwaSegmentPredicate`'s
 * channel-specific branches). `facebook` has no contact-scoped conversation
 * concept, so it is intentionally excluded here.
 */
const CTWA_RETARGET_CHANNELS: ReadonlySet<string> = new Set(
  adsEligibleChannelTypes.options,
)

/**
 * `workspaceId` is optional for backward compat but should always be passed
 * when available — without it, a criteria whose only condition is `botField`
 * (workspace-scoped, requires `workspaceId` to build its EXISTS predicate)
 * would be reported as "no predicate" even though `buildContactWhere` /
 * `applyContactFilter` (which DO receive `workspaceId`) resolve a real one.
 */
export const contactFilterHasPredicate = (
  criteria: FilterCriteriaInput,
  workspaceId?: string,
): boolean => hasWhereParts(applyContactFilter(criteria, workspaceId))

type ContactFilterContext = {
  timezone: string
  workingHoursTimezone: string
  /** Optional workspace scope, read only by the `ctwaRetarget` case. */
  workspaceId?: string
}

const conversationExists = joinTableExists(
  conversationModel,
  conversationModel.contactId,
)

const questionnaireSubmissionExists = joinTableExists(
  questionnaireSubmissionModel,
  questionnaireSubmissionModel.contactId,
)

const couponExists = (
  predicate: (contactId: AnyColumn, workspaceId: AnyColumn) => SQL,
  negate = false,
): ContactWhere =>
  existsWhere(
    (contactId, contactTable) =>
      sql`SELECT 1 FROM ${couponModel} WHERE ${couponModel.issuedContactId} = ${contactId} AND ${predicate(contactId, contactTable.workspaceId)}`,
    negate,
  )

const toStringArrayValue = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === "string" && item !== "",
  )

const combineWithOr = (predicates: SQL[]): SQL | undefined => {
  if (predicates.length === 0) {
    return
  }

  return predicates
    .slice(1)
    .reduce(
      (combined, predicate) => sql`${combined} OR ${predicate}`,
      predicates[0],
    )
}

const buildConversationAssignedWhere = (
  operator: string,
  value: unknown,
): ContactWhere => {
  if (operator === operatorTypes.enum.isEmpty) {
    return conversationExists(
      sql`(${conversationModel.assignedUserId} IS NOT NULL OR ${conversationModel.assignedInboxTeamId} IS NOT NULL)`,
      true,
    )
  }

  const positive =
    operator === operatorTypes.enum.eq || operator === operatorTypes.enum.in
  const negative =
    operator === operatorTypes.enum.ne || operator === operatorTypes.enum.notIn
  if (!(positive || negative)) {
    return {}
  }

  const selection = parseConversationAssigneeValues(toStringArrayValue(value))
  const predicates: SQL[] = []

  if (selection.userIds.length > 0) {
    predicates.push(
      inArray(conversationModel.assignedUserId, selection.userIds),
    )
  }
  if (selection.inboxTeamIds.length > 0) {
    predicates.push(
      inArray(conversationModel.assignedInboxTeamId, selection.inboxTeamIds),
    )
  }
  if (selection.hasUnassigned) {
    predicates.push(
      sql`${conversationModel.assignedUserId} IS NULL AND ${conversationModel.assignedInboxTeamId} IS NULL`,
    )
  }

  const predicate = combineWithOr(predicates)
  return predicate ? conversationExists(predicate, negative) : {}
}

/**
 * Dynamic per-coupon-topic condition (one filter field per real workspace
 * topic, `field: "couponTopic"` + runtime `topicId` — same shape as custom
 * fields): `isNotEmpty` = issued this topic, `used` = redeemed this topic,
 * `eq` = issued this topic with a specific coupon code.
 */
const buildCouponTopicWhere = (
  topicId: string | undefined,
  operator: string,
  value: unknown,
): ContactWhere => {
  if (!topicId) {
    return {}
  }

  const topicPredicate = (_contactId: AnyColumn, workspaceId: AnyColumn) =>
    sql`${couponModel.workspaceId} = ${workspaceId} AND ${couponModel.topicId} = ${topicId}`

  if (operator === operatorTypes.enum.isNotEmpty) {
    return couponExists(topicPredicate)
  }

  if (operator === operatorTypes.enum.used) {
    return couponExists(
      (_contactId, workspaceId) =>
        sql`${couponModel.workspaceId} = ${workspaceId} AND ${couponModel.topicId} = ${topicId} AND ${couponModel.usedAt} IS NOT NULL`,
    )
  }

  if (
    operator === operatorTypes.enum.eq &&
    typeof value === "string" &&
    value
  ) {
    return couponExists(
      (_contactId, workspaceId) =>
        sql`${couponModel.workspaceId} = ${workspaceId} AND ${couponModel.topicId} = ${topicId} AND ${couponModel.code} ILIKE ${escapeLikePattern(value)}`,
    )
  }

  return {}
}

const EMAIL_KEYWORD_PATTERN = /@/
const PURE_DIGITS_KEYWORD_PATTERN = /^\d+$/

type SmartKeywordOptions = {
  /** The workspace the keyword is searched in: scopes the source-id lookup to its inboxes. */
  workspaceId: string
  /** Required: `false` keeps email and phone out of the search (caller lacks the permission). */
  includeEmailAndPhone: boolean
  includeSourceId?: boolean
}

export const buildSmartKeywordWhere = (
  keyword: string,
  options: SmartKeywordOptions,
): ContactWhere => {
  // Full-width digits and letters (`０３２５…`) become their ASCII forms, so
  // they reach the digit and phone branches. The exact source id keeps the
  // keyword as typed.
  const searchKeyword = normalizeContactSearchKeyword(keyword)
  if (searchKeyword === "") {
    return {}
  }

  const { includeEmailAndPhone } = options
  const includeSourceId = options.includeSourceId !== false
  const likeKeyword = likeContains(searchKeyword.toLowerCase())
  const sourceIdWhere = includeSourceId
    ? contactSourceIdMatches(
        options.workspaceId,
        keyword.trim(),
        includeEmailAndPhone,
      )
    : undefined

  // When the scope hides email/phone, email- and phone-like inputs fall back
  // here instead of returning {} — an empty where would silently drop the
  // keyword and render a fully unfiltered list.
  //
  // A multi-word keyword ("Nguyen Van") often spans firstName and lastName, so
  // every word must match one of the name columns, in any order.
  const namesWhere: ContactWhere = {
    RAW: (table: RawTable): SQL =>
      contactNamesMatch(
        table.firstName,
        table.lastName,
        table.displayName,
        contactSearchWords(searchKeyword),
      ),
  }
  const phoneWhere: ContactWhere = {
    RAW: (table: RawTable): SQL =>
      contactPhoneMatches(table.phoneNumber, phoneSearchNeedle(searchKeyword)),
  }
  const namesAndSourceIdWhere: ContactWhere = {
    OR: [namesWhere, ...(sourceIdWhere ? [sourceIdWhere] : [])],
  }

  if (EMAIL_KEYWORD_PATTERN.test(searchKeyword)) {
    return includeEmailAndPhone
      ? { email: { ilike: likeKeyword } }
      : namesAndSourceIdWhere
  }

  if (PURE_DIGITS_KEYWORD_PATTERN.test(searchKeyword)) {
    return {
      OR: [
        // A pasted contact id matches exactly; longer digit runs cannot be ids.
        ...(isBigintId(searchKeyword) ? [{ id: searchKeyword }] : []),
        namesWhere,
        ...(includeEmailAndPhone
          ? [{ email: { ilike: likeKeyword } }, phoneWhere]
          : []),
        ...(sourceIdWhere ? [sourceIdWhere] : []),
      ],
    }
  }

  if (isPhoneLikeKeyword(searchKeyword)) {
    return includeEmailAndPhone ? phoneWhere : namesAndSourceIdWhere
  }

  return namesAndSourceIdWhere
}

export function buildContactWhere(input: FilterWhereInput): ContactWhere {
  const where: ContactWhere = {
    workspaceId: input.workspaceId,
  }

  const filters = [
    input.keyword
      ? buildSmartKeywordWhere(input.keyword, {
          workspaceId: input.workspaceId,
          includeEmailAndPhone: input.includeEmailAndPhone,
        })
      : undefined,
    input.contactFilter
      ? applyContactFilter(input.contactFilter, input.workspaceId)
      : undefined,
  ].filter((filter): filter is ContactWhere =>
    filter ? hasWhereParts(filter) : false,
  )

  if (filters.length === 1) {
    return {
      ...where,
      ...filters[0],
    }
  }

  if (filters.length > 1) {
    return {
      ...where,
      AND: filters,
    }
  }

  return where
}

/**
 * The filter as a `Contact` predicate: `true` = matches every contact (no
 * conditions), `false` = matches nobody (fail closed), otherwise the SQL.
 */
const resolveContactFilterPredicate = (
  workspaceId: string,
  contactFilter: FilterCriteriaInput,
): SQL | boolean => {
  if (contactFilter.conditions.length === 0) {
    return true
  }

  if (!contactFilterHasPredicate(contactFilter, workspaceId)) {
    return false
  }

  const contactWhere = buildContactWhere({
    workspaceId,
    contactFilter,
  })
  return relationsFilterToSQL(contactModel, contactWhere as never) ?? false
}

/** Boolean SQL for a `Contact` row matching the filter (`TRUE`/`FALSE` when constant). */
export const buildContactFilterMatchSQL = ({
  workspaceId,
  contactFilter,
}: {
  workspaceId: string
  contactFilter: FilterCriteriaInput
}): SQL => {
  const predicate = resolveContactFilterPredicate(workspaceId, contactFilter)
  if (typeof predicate === "boolean") {
    return predicate ? sql`TRUE` : sql`FALSE`
  }
  return predicate
}

export const buildContactInboxContactFilterSQL = ({
  contactIdColumn,
  workspaceId,
  contactFilter,
}: {
  contactIdColumn: AnyColumn
  workspaceId: string
  contactFilter: FilterCriteriaInput
}): SQL => {
  const predicate = resolveContactFilterPredicate(workspaceId, contactFilter)
  if (typeof predicate === "boolean") {
    return predicate ? sql`TRUE` : sql`FALSE`
  }

  return sql`${contactIdColumn} IN (SELECT ${contactModel.id} FROM ${contactModel} WHERE ${predicate})`
}

export function applyContactFilter(
  criteria: FilterCriteriaInput,
  workspaceId?: string,
): ContactWhere {
  const conditions = criteria.conditions as FilterConditionInput[]
  if (conditions.length === 0) {
    return {}
  }

  const context: ContactFilterContext = {
    timezone: resolveFilterTimezone(criteria.timezone),
    workingHoursTimezone: resolveFilterTimezone(criteria.workingHoursTimezone),
    workspaceId,
  }
  const conditionWheres = conditions
    .map((condition) => buildConditionWhere(condition, context))
    .filter((w): w is ContactWhere => Object.keys(w).length > 0)

  if (conditionWheres.length === 0) {
    return {}
  }

  if (criteria.operator === "or") {
    return { OR: conditionWheres }
  }

  return { AND: conditionWheres }
}

function buildConditionWhere(
  condition: FilterConditionInput,
  context: ContactFilterContext,
): ContactWhere {
  const { timezone } = context
  const { field, operator, value } = condition

  switch (field) {
    case "fullName":
    case "email":
      return buildColumnWhere(field, operator, value, {
        caseInsensitiveEquality: true,
      })

    case "continent":
      return buildContinentWhere(operator, value)

    case "phone":
      return buildColumnWhere("phoneNumber", operator, value, {
        caseInsensitiveEquality: true,
      })

    case "lastComment":
      return buildLastCommentWhere(operator, value)

    case "gender":
    case "country":
    case "locale":
    case "timezone":
      return buildColumnWhere(field, operator, value)

    case "contactCreatedAt":
      return buildDateColumnWhere("createdAt", operator, value, timezone)

    case "contactCreatedDateMinutesAgo":
      return buildMinutesAgoWhere("createdAt", operator, value)

    case "lastSeen":
      return buildLatestContactInboxDateWhere(
        contactInboxModel.contactLastReadAt,
        operator,
        value,
        timezone,
      )

    case "lastSeenMinutesAgo":
      return buildLatestContactInboxMinutesAgoWhere(
        contactInboxModel.contactLastReadAt,
        operator,
        value,
      )

    case "lastSent":
      return buildLatestContactInboxDateWhere(
        contactInboxModel.lastOutboundMessageAt,
        operator,
        value,
        timezone,
      )

    case "lastInteraction":
      return buildLatestContactInboxDateWhere(
        contactInboxModel.lastIncomingMessageAt,
        operator,
        value,
        timezone,
      )

    case "firstMessageAt":
      return buildFirstMessageAtWhere(operator, value, timezone)

    case "lastInteractionMinutesAgo":
      return buildLatestContactInboxMinutesAgoWhere(
        contactInboxModel.lastIncomingMessageAt,
        operator,
        value,
      )

    case "lastUserInput":
      return buildLatestContactInboxTextWhere(
        contactInboxModel.lastUserInput,
        operator,
        value,
      )

    case "lastUserInputType":
      return buildLatestContactInboxTextWhere(
        contactInboxModel.lastUserInputType,
        operator,
        value,
      )

    case "consecutiveAiFailures":
      return buildLatestContactInboxNumberWhere(
        contactInboxModel.consecutiveFailedReply,
        operator,
        value,
      )

    case "followsBusinessOnInstagram":
      return buildContactInboxTriStateBooleanWhere(
        contactInboxModel.followsBusiness,
        operator,
        value,
        profileSnapshotFilterChannels.followsBusinessOnInstagram,
      )

    case "businessFollowsUserOnInstagram":
      return buildContactInboxTriStateBooleanWhere(
        contactInboxModel.businessFollowsContact,
        operator,
        value,
        profileSnapshotFilterChannels.businessFollowsUserOnInstagram,
      )

    case "verifiedAccountOnInstagram":
      return buildContactInboxTriStateBooleanWhere(
        contactInboxModel.accountVerified,
        operator,
        value,
        profileSnapshotFilterChannels.verifiedAccountOnInstagram,
      )

    case "followerCountOnInstagram":
      return buildLatestContactInboxNumberWhere(
        contactInboxModel.followerCount,
        operator,
        value,
        profileSnapshotFilterChannels.followerCountOnInstagram,
      )

    case "commentedOnPost":
      return buildCommentedOnPostWhere(operator, value, context.workspaceId)

    case "sentMessage":
      return buildSentMessageWhere(
        operator,
        value,
        context.workspaceId,
        normalizeForMatch,
      )

    case "lastDelivered":
      return buildLastDeliveredWhere(
        operator,
        value,
        context.workspaceId,
        timezone,
      )

    case "emailWasVerified":
      return buildBooleanColumn("emailVerified", operator, value)

    case "optedInForEmail":
      return buildBooleanColumn("emailOptIn", operator, value)

    case "optedInForSms":
      return buildBooleanColumn("smsOptIn", operator, value)

    case "existingContact":
      return buildExistingContactWhere(operator, value)

    case "hasContactInfo":
      return buildHasContactInfoWhere(operator, value)

    case "subscribedToBroadcast":
      return buildBooleanFromTimestamp("broadcastSubscribedAt", operator, value)

    case "blocked":
      return buildBooleanFromTimestamp("blockedAt", operator, value)

    case "interactedInLast24h":
      return buildExistsBooleanWhere(
        contactInboxExists,
        buildRecentInteractionPredicate(),
        operator,
        value,
      )

    case "fromCtwaAd":
      return buildExistsBooleanWhere(
        contactInboxExists,
        anyChannelAdConversationPredicate(),
        operator,
        value,
      )

    case "fromGoogleAd":
      return buildExistsBooleanWhere(
        contactInboxExists,
        googleClickPredicate(),
        operator,
        value,
      )

    case "fromTiktokAd":
      return buildExistsBooleanWhere(
        contactInboxExists,
        tiktokAdConversationPredicate(),
        operator,
        value,
      )

    // With an exact `adClick` selector, the clicks of one ad of one network;
    // without one, the saved numeric ad ids of the activity store.
    case "clickedAd":
      return condition.adClick === undefined
        ? buildContactActivityWhere(field, operator, value, context.workspaceId)
        : buildClickedAdSelectorWhere(condition.adClick, context.workspaceId)

    case "ctwaRetarget": {
      const segment = condition.segment
      if (
        typeof segment !== "string" ||
        !(ctwaRetargetSegments as readonly string[]).includes(segment) ||
        typeof condition.since !== "string" ||
        typeof condition.until !== "string"
      ) {
        return {}
      }
      if (
        condition.channel !== undefined &&
        !CTWA_RETARGET_CHANNELS.has(condition.channel)
      ) {
        return {}
      }
      const { since, until } = ctwaRetargetDateRange(
        condition.since,
        condition.until,
      )
      return existsWhere((contactId, table) =>
        buildCtwaSegmentContactExists(
          {
            segment: segment as (typeof ctwaRetargetSegments)[number],
            adId: condition.adId,
            since,
            until,
            workspaceId: context.workspaceId,
            integrationWhatsappId: condition.integrationWhatsappId,
            channel: condition.channel as CtwaSegmentPredicateInput["channel"],
          },
          contactId,
          table.workspaceId,
        ),
      )
    }

    case "tags":
    case "source":
    case "currentChannel":
    case "inbox":
    case "language":
    case "broadcastSent":
    case "broadcastDelivered":
    case "broadcastSeen":
    case "broadcastClicked":
    case "broadcastFailed":
    case "subscribedToDripCampaign":
    case "entryPointsLinks":
    case "ctwaConversion":
    case "votedOnPoll":
      return buildRelationSetWhere(field, operator, value)

    case "questionnaireStarted":
      return buildExistsBooleanWhere(
        questionnaireSubmissionExists,
        sql`${questionnaireSubmissionModel.questionnaireId} IN (SELECT ${questionnaireModel.id} FROM ${questionnaireModel} WHERE ${questionnaireModel.workspaceId} = ${questionnaireSubmissionModel.workspaceId})`,
        operator,
        value,
      )

    case "questionnaireInProgress":
      return buildExistsBooleanWhere(
        questionnaireSubmissionExists,
        sql`${questionnaireSubmissionModel.status} = 'inProgress' AND ${questionnaireSubmissionModel.questionnaireId} IN (SELECT ${questionnaireModel.id} FROM ${questionnaireModel} WHERE ${questionnaireModel.workspaceId} = ${questionnaireSubmissionModel.workspaceId})`,
        operator,
        value,
      )

    case "questionnaireFinished":
      return buildExistsBooleanWhere(
        questionnaireSubmissionExists,
        sql`${questionnaireSubmissionModel.status} = 'completed' AND ${questionnaireSubmissionModel.questionnaireId} IN (SELECT ${questionnaireModel.id} FROM ${questionnaireModel} WHERE ${questionnaireModel.workspaceId} = ${questionnaireSubmissionModel.workspaceId})`,
        operator,
        value,
      )

    case "couponTopic":
      return buildCouponTopicWhere(condition.topicId, operator, value)

    case "leaderboardScore":
      return buildLeaderboardScoreWhere(
        condition.leaderboardId,
        operator,
        value,
      )

    case "pipelineItem":
      return buildPipelineItemConditionWhere(condition, context.workspaceId)

    case "conversationAssigned":
      return buildConversationAssignedWhere(operator, value)

    case "customField":
      return buildCustomFieldWhere({ ...condition, timezone })

    case "isWithinWorkingHours":
      return buildIsWithinWorkingHoursWhere({
        operator,
        value,
        workspaceId: context.workspaceId,
        timezone: context.workingHoursTimezone,
      })

    case "botField":
      return buildBotFieldWhere({
        ...condition,
        timezone,
        workspaceId: context.workspaceId,
      })

    case "archived":
      return buildExistsBooleanWhere(
        conversationExists,
        sql`${conversationModel.archivedAt} IS NOT NULL`,
        operator,
        value,
      )

    case "followUp":
      return buildExistsBooleanWhere(
        conversationExists,
        sql`${conversationModel.followed} = true`,
        operator,
        value,
      )

    case "conversationTransferredToHuman":
      if (
        operator === operatorTypes.enum.in ||
        operator === operatorTypes.enum.notIn
      ) {
        return buildBotPauseKindWhere(operator, value)
      }
      return buildExistsBooleanWhere(
        conversationExists,
        isBotPausedSql(
          conversationModel.botEnabled,
          conversationModel.botResumeAt,
        ),
        operator,
        value,
      )

    case "botState":
      return buildBotStateWhere(operator, value)

    case "botResumesAt":
      return buildBotResumesAtWhere(operator, value, timezone)

    case "orderMarked":
      return buildExistsBooleanWhere(
        conversationExists,
        sql`${isCommentConversationSql(conversationModel.sourceId)} AND ${conversationModel.orderMarkedAt} IS NOT NULL`,
        operator,
        value,
      )

    // Only comment threads record the live state; NULL (never observed) is not live.
    case "commentedDuringLive":
      return buildExistsBooleanWhere(
        conversationExists,
        sql`${conversationModel.sourcePostLiveState} = 'live'`,
        operator,
        value,
      )

    case "reviewRecommendation":
      return buildReviewRecommendationWhere(operator, value)

    case "unreplied":
      return buildExistsBooleanWhere(
        contactInboxExists,
        sql`${contactInboxModel.lastIncomingMessageAt} IS NOT NULL AND (${contactInboxModel.lastOutboundMessageAt} IS NULL OR ${contactInboxModel.lastIncomingMessageAt} > ${contactInboxModel.lastOutboundMessageAt})`,
        operator,
        value,
      )

    case "unread":
      return buildExistsBooleanWhere(
        conversationExists,
        sql`${conversationModel.lastActivityAt} IS NOT NULL AND (${conversationModel.agentLastReadAt} IS NULL OR ${conversationModel.lastActivityAt} > ${conversationModel.agentLastReadAt})`,
        operator,
        value,
      )

    // Purchases (web shop and API orders, not cancelled) and the web shop cart.
    case "totalSpent":
    case "numberOfOrders":
      return buildOrderNumberWhere(field, operator, value)

    case "orderStatus":
      return buildOrderStatusWhere(operator, value)

    case "bought":
      return buildLastPurchaseWhere(operator, value, timezone)

    case "boughtItems":
      return buildBoughtItemsWhere(operator, value)

    case "shoppingCartContainsItems":
      return buildCartContainsWhere(operator, value)

    case "shoppingCartIsEmpty":
      return buildCartIsEmptyWhere(operator, value)

    case "shoppingCartTotal":
      return buildCartValueWhere("total", operator, value)

    case "shoppingCartSubtotal":
      return buildCartValueWhere("subtotal", operator, value)

    case "contactId":
      return buildContactIdWhere(operator, value)

    default:
      if (isContactIdentifierFilterField(field)) {
        return buildContactIdentifierWhere(
          field,
          operator,
          value,
          context.workspaceId,
        )
      }
      return isContactActivityFilterField(field)
        ? buildContactActivityWhere(field, operator, value, context.workspaceId)
        : {}
  }
}

/**
 * `Contact.id` by exact match. Anything that is not a bigint id, any other
 * operator, or a value of the wrong shape matches nobody: `{}` would drop the
 * condition and widen the audience.
 */
function buildContactIdWhere(operator: string, value: unknown): ContactWhere {
  const shape = valueShapeOf(CONTACT_ID_OPERATOR_SHAPES, operator)
  const raw = shape && stringValues(shape, value)
  if (!raw || raw.length === 0) {
    return matchesNobody
  }
  // Trimmed like the editor does, so a stored or imported " 123 " is "123".
  const ids = raw.map(normalizeContactId)
  if (!ids.every((id): id is string => id !== null)) {
    return matchesNobody
  }
  const unique = [...new Set(ids)]
  if (exceedsExactMatchLimits(raw.length, unique.length)) {
    return matchesNobody
  }
  return buildColumnWhere("id", operator, shape === "list" ? unique : unique[0])
}

/**
 * Bought a product: `eq` that one, `ne` never that one (contacts who never
 * bought included), `isEmpty` never bought anything.
 */
function buildBoughtItemsWhere(operator: string, value: unknown): ContactWhere {
  if (operator === operatorTypes.enum.isEmpty) {
    return boughtItemExists(undefined, true)
  }
  const values = (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === "string" && item !== "",
  )
  if (values.length === 0) {
    return {}
  }
  const positive =
    operator === operatorTypes.enum.eq || operator === operatorTypes.enum.in
  const negative =
    operator === operatorTypes.enum.ne || operator === operatorTypes.enum.notIn
  if (!(positive || negative)) {
    return {}
  }
  // Only ids that cast to a bigint: one malformed value must not fail the
  // whole contact query. With none left, nobody bought "it".
  const productIds = values.filter((id) => PRODUCT_ID_PATTERN.test(id))
  return boughtItemExists(
    productIds.length > 0
      ? sql`${orderItemModel.productId} IN (${sql.join(
          productIds.map((id) => sql`${id}::bigint`),
          sql`, `,
        )})`
      : sql`false`,
    negative,
  )
}

/** A product id as stored: a positive bigint, safely within its range. */
const PRODUCT_ID_PATTERN = /^\d{1,18}$/
