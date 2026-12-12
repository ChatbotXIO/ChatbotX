import { REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL } from "@chatbotx.io/utils/conversation"
import { sql } from "drizzle-orm"
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type ConversationBotPauseReason,
  type ConversationSourcePostLiveState,
  conversationBotPauseReasons,
  conversationSourcePostLiveStates,
} from "../partials/conversation"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import type { ConversationTranslationState } from "../partials/translation"
import { userModel } from "./auth-user"
import { contactModel } from "./contact"
import { inboxTeamModel } from "./inbox-team"
import { workspaceModel } from "./workspace"

export const sourcePostLiveState = pgEnum(
  "sourcePostLiveState",
  conversationSourcePostLiveStates.options as [
    ConversationSourcePostLiveState,
    ...ConversationSourcePostLiveState[],
  ],
)

export const botPauseReason = pgEnum(
  "botPauseReason",
  conversationBotPauseReasons.options as [
    ConversationBotPauseReason,
    ...ConversationBotPauseReason[],
  ],
)

export const conversationModel = pgTable(
  "Conversation",
  {
    ...sharedColumns,
    botEnabled: boolean().default(true).notNull(),
    botResumeAt: timestamp(timestampConfig),
    archivedAt: timestamp(timestampConfig),
    additionalAttributes: jsonb().$type<{
      [x: string]: unknown
      translation?: ConversationTranslationState
    }>(),
    contactLastReadAt: timestamp(timestampConfig),
    agentLastReadAt: timestamp(timestampConfig),
    aiContextLastMessageId: bigintAsString(),
    lastActivityAt: timestamp(timestampConfig),
    followed: boolean().default(false).notNull(),
    assignedUserId: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    assignedInboxTeamId: bigintAsString().references(() => inboxTeamModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    contactId: bigintAsString()
      .notNull()
      .references(() => contactModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    sourceId: text(),
    lastStep: text(),
    currentStep: text(),
    adminRepliedAt: timestamp(timestampConfig),
    contactRepliedAt: timestamp(timestampConfig),
    /** Start of the open window in which a human reply is owed (DM only). */
    awaitingHumanReplySince: timestamp(timestampConfig),
    /**
     * Last instant a HUMAN closed the reply window (agent reply claim, an
     * external native-app echo, archive); stale inbound events are ignored.
     * Bot closes do not advance it.
     */
    awaitingHumanReplyClosedAt: timestamp(timestampConfig),
    /** Instant `assignedUserId` last changed to a non-null user. */
    assignedUserAt: timestamp(timestampConfig),
    /**
     * Response SLA snapshot of the open waiting window (see
     * `ResponseSlaPolicy`): the working-time deadline, the instant it turns
     * "breaching", and the target it was computed from. Set and cleared
     * together with `awaitingHumanReplySince`; all NULL while no SLA applies.
     */
    responseDueAt: timestamp(timestampConfig),
    responseSlaBreachingAt: timestamp(timestampConfig),
    responseSlaTargetSeconds: integer(),
    /**
     * Inbox-filter markers. All are null until a writer records them, and null
     * means "not observed", never "no".
     *
     * Earliest contact-authored message of the conversation.
     */
    firstCustomerMessageAt: timestamp(timestampConfig),
    /** Last archive, reopen or assignment change (never written per message). */
    inboxStateChangedAt: timestamp(timestampConfig),
    /** First private reply sent to this comment conversation's commenter. */
    privateReplyAt: timestamp(timestampConfig),
    /** When a member marked this comment conversation as an order. */
    orderMarkedAt: timestamp(timestampConfig),
    /** Whether the commented post was live (comment conversations only). */
    sourcePostLiveState: sourcePostLiveState(),
    /** Why `botEnabled` is false (direct conversations only). */
    botPauseReason: botPauseReason(),
  },
  (table) => [
    uniqueIndex("Conversation_contactId_sourceId_key")
      .on(table.contactId, table.sourceId)
      .where(sql`${table.sourceId} IS NOT NULL`),
    uniqueIndex("Conversation_contactId_dm_key")
      .on(table.contactId)
      .where(sql`${table.sourceId} IS NULL`),
    index("Conversation_contactId_idx").on(table.contactId),
    // The comment threads of one post: a post's comments live on one conversation
    // per commenter, all sharing `sourceId = externalPostId`. The trailing
    // columns match the read order (newest-active first), so one post's threads
    // come off the index already sorted and the capped read stops early.
    index("Conversation_workspaceId_sourceId_lastActivityAt_id_idx")
      .using(
        "btree",
        table.workspaceId.asc().nullsLast(),
        table.sourceId.asc().nullsLast(),
        table.lastActivityAt.desc().nullsLast(),
        table.id.desc(),
      )
      .where(sql`${table.sourceId} IS NOT NULL`),
    // The review threads of a workspace (`kind=review`: the inbox list, counts
    // and member scope read them by `sourceId LIKE 'review:%'`), one index per
    // list order, so a page walks the threads already sorted and stops at the
    // LIMIT: each contact `blockedAt` probe is paid per returned row, not per
    // review thread of the workspace (5,000 threads: 15,109 buffers per page
    // without them, 157 with them). The predicate is the one of
    // `isReviewConversationSql` (both read `REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL`),
    // so the planner can always prove the query implies it.
    index("Conversation_workspaceId_lastActivityAt_id_review_idx")
      .using(
        "btree",
        table.workspaceId.asc().nullsLast(),
        table.lastActivityAt.desc().nullsLast(),
        table.id.desc(),
      )
      .where(
        sql`${table.sourceId} LIKE ${sql.raw(REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL)}`,
      ),
    // `order=waitingLongest` (oldest unanswered message first) of the same threads.
    index("Conversation_workspaceId_contactRepliedAt_id_review_idx")
      .on(table.workspaceId, table.contactRepliedAt, table.id)
      .where(
        sql`${table.sourceId} LIKE ${sql.raw(REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL)}`,
      ),
    index("Conversation_assignedUserId_idx")
      .on(table.assignedUserId)
      .where(sql`${table.assignedUserId} IS NOT NULL`),
    // Inbox SLA filter: only the (few) conversations with an open SLA window.
    index("Conversation_workspaceId_responseDueAt_idx")
      .on(table.workspaceId, table.responseDueAt)
      .where(sql`${table.responseDueAt} IS NOT NULL`),
    index("Conversation_aiContextLastMessageId_idx").on(
      table.aiContextLastMessageId,
    ),
    index("Conversation_workspaceId_lastActivityAt_id_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.lastActivityAt.desc().nullsLast(),
      table.id.desc(),
    ),
    index("Conversation_workspaceId_assignedUserId_lastActivityAt_id_idx")
      .on(
        table.workspaceId,
        table.assignedUserId,
        table.lastActivityAt.desc(),
        table.id.desc(),
      )
      .where(sql`${table.assignedUserId} IS NOT NULL`),
    // Inbox date filter on the customer's first message (created-in-range).
    // Range lookup only: it does not carry the list order (lastActivityAt), so
    // the planner cannot walk it under LIMIT and filter the rest.
    index("Conversation_workspaceId_firstCustomerMessageAt_idx").on(
      table.workspaceId,
      table.firstCustomerMessageAt,
    ),
    // "Updated" date filter: the conversations that ever had an archive,
    // reopen or assignment change. Range lookup only, like the index above.
    index("Conversation_workspaceId_inboxStateChangedAt_idx")
      .on(table.workspaceId, table.inboxStateChangedAt)
      .where(sql`${table.inboxStateChangedAt} IS NOT NULL`),
    index("Conversation_ws_team_lastActivity_id_idx")
      .on(
        table.workspaceId,
        table.assignedInboxTeamId,
        table.lastActivityAt.desc(),
        table.id.desc(),
      )
      .where(sql`${table.assignedInboxTeamId} IS NOT NULL`),
  ],
)
