import {
  type AnyColumn,
  and,
  db,
  eq,
  inArray,
  isNotNull,
  type SQL,
  sql,
} from "../../client"
import type { IntelligenceOutput } from "../../partials/conversation-intelligence"
import {
  conversationAnalysisModel as analysis,
  conversationEpisodeModel as episode,
} from "../../schema"

export type IntelligenceFilters = {
  intelligenceOutcomes?: IntelligenceOutput["outcome"][]
  intelligencePriorities?: IntelligenceOutput["priority"][]
  needsAttention?: boolean
}

export function hasIntelligenceFilters(filters: IntelligenceFilters) {
  return !!(
    filters.intelligenceOutcomes?.length ||
    filters.intelligencePriorities?.length ||
    filters.needsAttention
  )
}

/** The episode is the conversation's newest one (a newer episode replaces its snapshot). Built per call: module-level `sql` breaks tests that mock the client. */
const newestEpisodeSql = () =>
  sql`NOT EXISTS (SELECT 1 FROM "ConversationEpisode" newer WHERE newer."workspaceId" = ${episode.workspaceId} AND newer."conversationId" = ${episode.conversationId} AND (newer."activationVersion",newer."startedAt",newer.id) > (${episode.activationVersion},${episode.startedAt},${episode.id}))`

const outputFilterSql = (filters: IntelligenceFilters): (SQL | undefined)[] => [
  filters.intelligenceOutcomes?.length
    ? inArray(sql`${analysis.output}->>'outcome'`, filters.intelligenceOutcomes)
    : undefined,
  filters.intelligencePriorities?.length
    ? inArray(
        sql`${analysis.output}->>'priority'`,
        filters.intelligencePriorities,
      )
    : undefined,
  // Written with latestAnalysisId from the same output's priority.
  filters.needsAttention ? isNotNull(episode.attentionPriority) : undefined,
]

/**
 * The conversation's snapshot (the latest analysis of its newest episode)
 * matches the filters. Read straight from SQL: an analysis whose source
 * messages were deleted or edited is unlinked (`latestAnalysisId = null`) by
 * the retention scan, and the evidence views re-validate their sources.
 */
export function intelligenceSnapshotSql(
  workspaceId: string,
  conversationId: AnyColumn | SQL,
  filters: IntelligenceFilters,
): SQL {
  return sql`EXISTS (SELECT 1 FROM ${episode} INNER JOIN ${analysis} ON ${and(
    eq(analysis.workspaceId, episode.workspaceId),
    eq(analysis.episodeId, episode.id),
    eq(analysis.id, episode.latestAnalysisId),
  )} WHERE ${and(
    eq(episode.workspaceId, workspaceId),
    sql`${episode.conversationId} = ${conversationId}`,
    newestEpisodeSql(),
    ...outputFilterSql(filters),
  )})`
}

export const intelligenceSnapshotRepository = {
  /** The snapshot of each listed conversation that has one (for its badge). */
  latest(workspaceId: string, conversationIds: string[]) {
    if (!conversationIds.length) {
      return Promise.resolve([])
    }
    return db
      .select({
        episode: {
          conversationId: episode.conversationId,
          sourceRevision: episode.sourceRevision,
        },
        analysis: {
          settingsVersion: analysis.settingsVersion,
          sourceRevision: analysis.sourceRevision,
          output: sql<
            Pick<IntelligenceOutput, "outcome" | "priority">
          >`jsonb_build_object('outcome',${analysis.output}->'outcome','priority',${analysis.output}->'priority')`,
        },
      })
      .from(episode)
      .innerJoin(
        analysis,
        and(
          eq(analysis.workspaceId, episode.workspaceId),
          eq(analysis.episodeId, episode.id),
          eq(analysis.id, episode.latestAnalysisId),
        ),
      )
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          inArray(episode.conversationId, conversationIds),
          newestEpisodeSql(),
        ),
      )
  },
}
