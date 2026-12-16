import type {
  AiSeriesMemory,
  AiSeriesRunFacts,
  AiSeriesSchedule,
} from "@chatbotx.io/utils/ai-series-schedule"
import type { RecurrenceRule } from "@chatbotx.io/utils/recurrence"
import { sql } from "drizzle-orm"
import {
  check,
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
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import {
  type SocialPostLedgerOutcome,
  type SocialPostRecurrenceMode,
  socialPostLedgerOutcomes,
  socialPostRecurrenceModes,
} from "../partials/social-post"
import { socialPostModel } from "./social-post"
import { workspaceModel } from "./workspace"

export const socialPostRecurrenceOutcome = pgEnum(
  "socialPostRecurrenceOutcome",
  socialPostLedgerOutcomes.options as [
    SocialPostLedgerOutcome,
    ...SocialPostLedgerOutcome[],
  ],
)

export const socialPostRecurrenceMode = pgEnum(
  "socialPostRecurrenceMode",
  socialPostRecurrenceModes.options as [
    SocialPostRecurrenceMode,
    ...SocialPostRecurrenceMode[],
  ],
)

/**
 * The schedule of a repeating post, 1-1 with its template `SocialPost` (a
 * draft that is never published itself). Each due slot spawns a child post
 * (`parentSocialPostId`) that is scheduled for that slot.
 *
 * `mode = 'ai'` is a different series on the same table: its template post only
 * holds the destinations, each run is written by AI `AI_SERIES_PREPARE_LEAD_HOURS` ahead
 * of its slot and waits for a person to approve it. `nextRunAt` is the slot of
 * the next run to prepare. `rule` is required by the column but is not the AI
 * series' schedule (that is `aiSchedule`): it only carries the series' time
 * zone, and nothing reads it as a recurrence.
 *
 * Template decision: NOT copied by templates (neither is its template post):
 * a series is bound to one workspace's connected destinations.
 */
export const socialPostRecurrenceModel = pgTable(
  "SocialPostRecurrence",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    socialPostId: bigintAsString()
      .notNull()
      .references(() => socialPostModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    /** Validated with `recurrenceRuleSchema` at every write. */
    rule: jsonb().$type<RecurrenceRule>().notNull(),
    /** The next slot to materialise; null once the series is exhausted. */
    nextRunAt: timestamp(timestampConfig),
    /** Every slot at or before this instant has a ledger row. */
    accountedThroughAt: timestamp(timestampConfig),
    /** Occurrences created so far; what `afterOccurrences` is measured against. */
    occurrenceCount: integer().notNull().default(0),
    pausedAt: timestamp(timestampConfig),
    endedAt: timestamp(timestampConfig),
    mode: socialPostRecurrenceMode().notNull().default("copy"),
    /** AI series only: what the posts are about, written by the seller (untrusted text for the model). */
    aiTopic: text(),
    /** AI series only: the language its runs are written in (a BCP-47 code such as `ja`); null: the page's. Carried onto each run's draft (`aiStudio.language`). */
    language: text(),
    /** AI series only: validated with `aiSeriesScheduleSchema` at every write. */
    aiSchedule: jsonb().$type<AiSeriesSchedule>(),
    /** AI series only: what the last runs used, so the next run does not repeat them. */
    aiMemory: jsonb().$type<AiSeriesMemory>(),
    /** AI series only: the claim on the run at `nextRunAt`, compared with the database clock. */
    aiPrepareLeaseExpiresAt: timestamp(timestampConfig),
    /** AI series only: claims of the run at `nextRunAt` so far (the retry count of that slot); back to 0 when the slot changes. */
    aiPrepareAttempts: integer().notNull().default(0),
    /**
     * AI series only: the fence a claim holder settles under. It only goes up:
     * every claim and every edit (topic, schedule, destinations, pause, resume,
     * end) adds one, so a worker holding an older number can no longer settle.
     */
    aiPrepareFence: integer().notNull().default(0),
  },
  (table) => [
    uniqueIndex("SocialPostRecurrence_socialPostId_key").on(table.socialPostId),
    check(
      "SocialPostRecurrence_ai_fields_check",
      sql`${table.mode} = 'copy' OR (${table.aiTopic} IS NOT NULL AND char_length(${table.aiTopic}) <= 300 AND ${table.aiSchedule} IS NOT NULL)`,
    ),
    index("SocialPostRecurrence_workspaceId_idx").on(table.workspaceId),
    // Serves the per-minute due scan: a running series ordered by its next slot.
    index("SocialPostRecurrence_due_idx")
      .on(table.nextRunAt, table.id)
      .where(sql`${table.endedAt} IS NULL AND ${table.pausedAt} IS NULL`),
    // Serves the AI series' preparation scan: the running AI series by slot.
    index("SocialPostRecurrence_aiDue_idx")
      .on(table.nextRunAt, table.id)
      .where(
        sql`${table.mode} = 'ai' AND ${table.endedAt} IS NULL AND ${table.pausedAt} IS NULL`,
      ),
    // The per-workspace cap on live AI series.
    index("SocialPostRecurrence_aiWorkspace_idx")
      .on(table.workspaceId)
      .where(sql`${table.mode} = 'ai' AND ${table.endedAt} IS NULL`),
  ],
)

/**
 * The ledger of a repeating post: one row per slot, written in the same
 * transaction that advances the series, so a date that produced no post is
 * still accounted for.
 */
export const socialPostRecurrenceOccurrenceModel = pgTable(
  "SocialPostRecurrenceOccurrence",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    recurrenceId: bigintAsString()
      .notNull()
      .references(() => socialPostRecurrenceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    /** `YYYY-MM-DD HH:mm` in the rule's zone when the slot was taken; immutable. */
    localSlot: text().notNull(),
    occurrenceAt: timestamp(timestampConfig).notNull(),
    outcome: socialPostRecurrenceOutcome().notNull(),
    /** AI series only: why the run could not be prepared (`prepareFailed`); a code, never a provider message. */
    errorCode: text(),
    /** AI series only: the product facts the run's post was written from (name, price), for the approval's "facts changed" check. */
    writtenFacts: jsonb().$type<AiSeriesRunFacts>(),
    /** The occurrence post, when `outcome` is `created` or an AI run's; kept as history if it is deleted. */
    socialPostId: bigintAsString().references(() => socialPostModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
  },
  (table) => [
    // The instant is part of the key for the same reason as the broadcast
    // ledger: a time zone edit or a DST change can make one wall-clock text name
    // two instants, or two texts one.
    uniqueIndex(
      "SocialPostRecurrenceOccurrence_recurrenceId_localSlot_occurrenceAt_key",
    ).on(table.recurrenceId, table.localSlot, table.occurrenceAt),
    index("SocialPostRecurrenceOccurrence_recurrenceId_occurrenceAt_idx").on(
      table.recurrenceId,
      table.occurrenceAt.desc(),
      table.id.desc(),
    ),
    index("SocialPostRecurrenceOccurrence_workspaceId_idx").on(
      table.workspaceId,
    ),
    index("SocialPostRecurrenceOccurrence_socialPostId_idx")
      .on(table.socialPostId)
      .where(sql`${table.socialPostId} IS NOT NULL`),
  ],
)
