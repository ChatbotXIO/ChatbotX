import { type SQL, type SQLWrapper, sql } from "drizzle-orm"
import {
  OWNER_EVIDENCE_WINDOW_MS,
  THREAD_IDLE_AFTER_MS,
} from "../partials/thread-control"

/**
 * SQL twin of `resolveThreadControlState`: true while a stored owned/standby row
 * is NOT idle, with the same boundaries (expiry or 24h-since-activity reached =
 * idle; the channel expiry REPLACES the 24h rule; no reference time keeps the
 * stored state). The caller tests the stored state itself.
 */
export const isThreadControlActiveSql = (
  columns: {
    lastIncomingMessageAt: SQLWrapper
    threadControlUpdatedAt: SQLWrapper
    threadOwnerExpiresAt: SQLWrapper
  },
  /** The instant the rule is read at (default: the statement's `NOW()`). */
  now: SQLWrapper = sql`NOW()`,
): SQL => {
  const {
    lastIncomingMessageAt,
    threadControlUpdatedAt,
    threadOwnerExpiresAt,
  } = columns
  return sql`(CASE
    WHEN ${threadOwnerExpiresAt} IS NOT NULL THEN ${threadOwnerExpiresAt} > ${now}
    WHEN ${lastIncomingMessageAt} IS NULL AND ${threadControlUpdatedAt} IS NULL THEN TRUE
    ELSE GREATEST(${lastIncomingMessageAt}, ${threadControlUpdatedAt}) > ${now} - ${sql.raw(String(THREAD_IDLE_AFTER_MS))} * INTERVAL '1 millisecond'
  END)`
}

/** The columns the activity clock of a routing thread is read from. */
type EpisodeColumns = {
  lastIncomingMessageAt: SQLWrapper
  threadControlUpdatedAt: SQLWrapper
  threadOwnerExpiresAt: SQLWrapper
}

/**
 * `column`'s current value while the thread is still inside its episode, NULL
 * once it had already gone idle. Customer activity recorded WITHOUT a routing
 * transition (tracking writes) starts a new episode on an idle thread, and the
 * exit marker (`threadAiExitReason`) of the old one must not come back with it.
 * Owner evidence (role, source, observation time) is NOT cleared this way: a
 * role with no provenance reads as fresh legacy evidence; its age is judged by
 * the readers (`isOwnerEvidenceFreshSql`, `resolveTakeBackDecision`).
 */
export const keptWhileActiveSql = (
  columns: EpisodeColumns,
  column: SQLWrapper,
): SQL =>
  sql`(CASE WHEN ${isThreadControlActiveSql(columns)} THEN ${column} END)`

/**
 * SQL twin of the freshness half of `resolveTakeBackDecision`: the owner label
 * was observed inside the current episode, i.e. not more than
 * `OWNER_EVIDENCE_WINDOW_MS` before the customer's latest message or the last
 * applied transition (the take-back reads the customer's message; a transition
 * can only be later than the evidence it carries). A label from an episode that
 * expired is not evidence of the present owner, whatever activity came since.
 */
export const isOwnerEvidenceFreshSql = (columns: {
  lastIncomingMessageAt: SQLWrapper
  threadControlUpdatedAt: SQLWrapper
  threadOwnerRoleObservedAt: SQLWrapper
}): SQL => {
  const {
    lastIncomingMessageAt,
    threadControlUpdatedAt,
    threadOwnerRoleObservedAt,
  } = columns
  return sql`(${threadOwnerRoleObservedAt} IS NOT NULL AND ${threadOwnerRoleObservedAt} >= COALESCE(GREATEST(${lastIncomingMessageAt}, ${threadControlUpdatedAt}), ${threadOwnerRoleObservedAt}) - ${sql.raw(String(OWNER_EVIDENCE_WINDOW_MS))} * INTERVAL '1 millisecond')`
}
