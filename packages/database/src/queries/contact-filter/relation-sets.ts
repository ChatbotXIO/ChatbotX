import { type AnyColumn, and, inArray, type SQL, sql } from "drizzle-orm"
import { operatorTypes } from "../../partials"
import {
  adsConversionEventModel,
  contactConversionModel,
  contactInboxModel,
  contactsOnBroadcastsModel,
  contactsOnSequenceModel,
  contactsToTagsModel,
  pollVoteModel,
  refLinkStatModel,
} from "../../schema"
import { adCausedPredicate } from "../ad-referral"
import { buildAdsConversionContactExists } from "./ctwa-retarget"
import { contactInboxExists, existsWhere, joinTableExists } from "./exists"
import type { ContactWhere, RelationExists } from "./types"

const tagsExists = joinTableExists(
  contactsToTagsModel,
  contactsToTagsModel.contactId,
)
const contactOnBroadcastExists = joinTableExists(
  contactsOnBroadcastsModel,
  contactsOnBroadcastsModel.contactId,
)
const contactOnSequenceExists = joinTableExists(
  contactsOnSequenceModel,
  contactsOnSequenceModel.contactId,
)
const pollVoteExists = joinTableExists(pollVoteModel, pollVoteModel.contactId)
const refLinkStatExists = joinTableExists(
  refLinkStatModel,
  refLinkStatModel.contactId,
)

const RELATION_SET_OPERATORS = new Set<string>([
  operatorTypes.enum.in,
  operatorTypes.enum.notIn,
  operatorTypes.enum.eq,
  operatorTypes.enum.ne,
  operatorTypes.enum.isEmpty,
])

type RelationSetFilter = {
  exists: RelationExists
  column: AnyColumn
  hasValuePredicate?: SQL
  extraPredicate?: SQL
}

const combinePredicates = (
  ...predicates: Array<SQL | undefined>
): SQL | undefined => {
  const presentPredicates = predicates.filter(
    (predicate): predicate is SQL => predicate !== undefined,
  )
  if (presentPredicates.length === 0) {
    return
  }

  return presentPredicates
    .slice(1)
    .reduce(
      (combined, predicate) => sql`${combined} AND ${predicate}`,
      presentPredicates[0],
    )
}

const RELATION_SET_FILTERS: Record<string, RelationSetFilter> = {
  source: { exists: contactInboxExists, column: contactInboxModel.source },
  currentChannel: {
    exists: contactInboxExists,
    column: contactInboxModel.channel,
  },
  inbox: { exists: contactInboxExists, column: contactInboxModel.inboxId },
  language: {
    exists: contactInboxExists,
    column: contactInboxModel.language,
    hasValuePredicate: sql`${contactInboxModel.language} IS NOT NULL AND ${contactInboxModel.language} <> ''`,
  },
  tags: { exists: tagsExists, column: contactsToTagsModel.tagId },
  broadcastSent: {
    exists: contactOnBroadcastExists,
    column: contactsOnBroadcastsModel.broadcastId,
    extraPredicate: sql`${contactsOnBroadcastsModel.sent} = true`,
  },
  broadcastDelivered: {
    exists: contactOnBroadcastExists,
    column: contactsOnBroadcastsModel.broadcastId,
    extraPredicate: sql`${contactsOnBroadcastsModel.deliveredAt} IS NOT NULL`,
  },
  broadcastSeen: {
    exists: contactOnBroadcastExists,
    column: contactsOnBroadcastsModel.broadcastId,
    extraPredicate: sql`${contactsOnBroadcastsModel.seenAt} IS NOT NULL`,
  },
  broadcastClicked: {
    exists: contactOnBroadcastExists,
    column: contactsOnBroadcastsModel.broadcastId,
    extraPredicate: sql`${contactsOnBroadcastsModel.clickedAt} IS NOT NULL`,
  },
  broadcastFailed: {
    exists: contactOnBroadcastExists,
    column: contactsOnBroadcastsModel.broadcastId,
    extraPredicate: sql`${contactsOnBroadcastsModel.failedAt} IS NOT NULL`,
  },
  subscribedToDripCampaign: {
    exists: contactOnSequenceExists,
    column: contactsOnSequenceModel.sequenceId,
  },
  // Multi-value eq/ne mean "voted on any of" / "voted on none of" the polls.
  votedOnPoll: { exists: pollVoteExists, column: pollVoteModel.pollId },
  entryPointsLinks: {
    exists: refLinkStatExists,
    column: refLinkStatModel.linkId,
  },
}

/**
 * "Has an ad-caused Auto send conversion of this type", lifetime: the per-contact summary
 * once the history backfill is done (the working table before), the event type
 * compared in each table's own column.
 */
const ctwaConversionWhere = (
  operator: string,
  value: unknown,
): ContactWhere => {
  const isEmpty = operator === operatorTypes.enum.isEmpty
  const positive =
    operator === operatorTypes.enum.in || operator === operatorTypes.enum.eq
  const values = isEmpty ? undefined : toArrayValue(value)

  return existsWhere(
    (contactId, table) =>
      buildAdsConversionContactExists({
        contactId,
        workspaceId: sql`${table.workspaceId}`,
        summary: and(
          adCausedPredicate(contactConversionModel),
          values && inArray(contactConversionModel.eventType, values),
        ),
        legacy: and(
          adCausedPredicate(adsConversionEventModel),
          values &&
            (values.length === 0
              ? sql`FALSE`
              : sql`${adsConversionEventModel.eventType}::text IN (${sql.join(
                  values.map((eventType) => sql`${eventType}`),
                  sql`, `,
                )})`),
        ),
      }),
    isEmpty || !positive,
  )
}

const toArrayValue = (value: unknown): string[] =>
  Array.isArray(value) ? (value as string[]) : [value as string]

export function buildRelationSetWhere(
  field: string,
  operator: string,
  value: unknown,
): ContactWhere {
  if (field === "ctwaConversion" && RELATION_SET_OPERATORS.has(operator)) {
    return ctwaConversionWhere(operator, value)
  }
  const filter = RELATION_SET_FILTERS[field]
  if (!(filter && RELATION_SET_OPERATORS.has(operator))) {
    return {}
  }

  if (operator === operatorTypes.enum.isEmpty) {
    return filter.exists(
      combinePredicates(filter.hasValuePredicate, filter.extraPredicate),
      true,
    )
  }

  const values = toArrayValue(value)
  const positive =
    operator === operatorTypes.enum.in || operator === operatorTypes.enum.eq
  return filter.exists(
    combinePredicates(inArray(filter.column, values), filter.extraPredicate),
    !positive,
  )
}
