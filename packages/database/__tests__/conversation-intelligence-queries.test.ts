import { expect, test } from "vitest"
import { db, sql } from "../src/client"
import { intelligenceReportRepository } from "../src/repositories/conversation-intelligence/reports"
import { conversationIntelligenceRepository as repo } from "../src/repositories/conversation-intelligence/repository"
import {
  hasIntelligenceFilters,
  intelligenceSnapshotRepository,
  intelligenceSnapshotSql,
} from "../src/repositories/conversation-intelligence/snapshots"
import { conversationModel } from "../src/schema"

test("snapshot filters stay workspace-scoped, use the newest episode and combine enum groups", () => {
  const query = db
    .select({ id: conversationModel.id })
    .from(conversationModel)
    .where(
      intelligenceSnapshotSql("101", conversationModel.id, {
        intelligenceOutcomes: ["RESOLVED", "WAITING_BUSINESS"],
        intelligencePriorities: ["HIGH"],
        needsAttention: true,
      }),
    )
    .toSQL()
  expect(query.sql).toContain("EXISTS")
  expect(query.sql).toContain('"ConversationEpisode"."workspaceId" =')
  expect(query.sql).toContain('"ConversationEpisode"."latestAnalysisId"')
  expect(query.sql).toContain('newer."conversationId"')
  expect(query.sql).toContain('newer."activationVersion"')
  expect(query.sql).toContain("->>'outcome' in")
  expect(query.sql).toContain("->>'priority' in")
  // Needs Attention reads the column the attention partial index covers.
  expect(query.sql).toContain(
    '"ConversationEpisode"."attentionPriority" is not null',
  )
  expect(query.params).toEqual(
    expect.arrayContaining(["101", "RESOLVED", "WAITING_BUSINESS", "HIGH"]),
  )
})
test("an empty conversation page never selects every snapshot", async () => {
  await expect(
    intelligenceSnapshotRepository.latest("101", []),
  ).resolves.toEqual([])
  expect(hasIntelligenceFilters({})).toBe(false)
  expect(hasIntelligenceFilters({ needsAttention: true })).toBe(true)
})

test("expired lease sweep includes missing leases independently of the attempt budget", () => {
  const expired = repo.expired().toSQL()
  expect(expired.sql).toContain("coalesce")
  expect(expired.sql).toContain("<= now()")
  expect(expired.params).toEqual(expect.arrayContaining(["running", 100]))
  expect(repo.due().toSQL().sql).toContain('"attempts" < 3')
  expect(repo.due().toSQL().sql).toContain(
    'row_number() over (partition by "ConversationEpisode"."workspaceId"',
  )
  // Word for word the partial index predicate, or the planner cannot use it.
  expect(repo.due().toSQL().sql).toContain(
    `"sources" @> '[{"role":"customer"}]'::jsonb AND "ConversationEpisode"."jobState" IN ('pending', 'running', 'failed')`,
  )
  const point = repo.episodeAt("1", "2", 3, new Date()).toSQL()
  expect(point.params).toEqual(expect.arrayContaining(["1", "2", 3]))
  expect(point.sql).toContain('order by "ConversationEpisode"."startedAt" desc')
})

test("report eligibility applies workspace, assigned scope, channel and inbox inside the cohort", () => {
  const { sql: query, params } = intelligenceReportRepository
    .visibleEpisodes({
      workspaceId: "101",
      previousFrom: new Date(),
      to: new Date(),
      scope: sql`"Conversation"."assignedUserId" = ${"202"}`,
      channels: ["messenger"],
      inboxIds: ["303"],
    })
    .toSQL()
  expect(params).toEqual(
    expect.arrayContaining(["101", "202", "303", "messenger"]),
  )
  expect(query).toContain('"assignedUserId"')
  expect(query).not.toContain("limit")
})
