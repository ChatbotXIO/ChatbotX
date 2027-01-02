// @vitest-environment node
import { db, eq, sql } from "@chatbotx.io/database/client"
import { intelligenceReportRepository } from "@chatbotx.io/database/repositories"
import {
  contactInboxModel,
  contactModel,
  conversationAnalysisModel,
  conversationEpisodeModel,
  conversationModel,
  customerCommitmentModel,
  customerIssueEventModel,
  customerIssueModel,
  inboxModel,
  messageModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { intelligenceReports } from "../../src/conversation-intelligence/reports"
import { conversationIntelligenceService as service } from "../../src/conversation-intelligence/service"
import { FULL_WORKSPACE_MEMBER_PERMISSIONS } from "../../src/workspace-member/permissions"

vi.mock("../../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: vi
    .fn()
    .mockResolvedValue({ freezeReason: null }),
}))
vi.mock("@chatbotx.io/redis", async (original) => ({
  ...(await original<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, load: () => Promise<unknown>) => load(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))

import { calculateIntelligenceReports as reference } from "../intelligence-report-reference"

const databaseUrl = process.env.DATABASE_URL
  ? new URL(process.env.DATABASE_URL)
  : null
const expected = process.env.E2E_THROWAWAY_DATABASE
const disposable =
  expected &&
  /^chatbotx_it_ci_[a-f0-9]{12}$/.test(expected) &&
  databaseUrl?.hostname === "127.0.0.1" &&
  databaseUrl.pathname === `/${expected}`
const enabled =
  disposable ||
  (databaseUrl?.port === "55432" && databaseUrl.pathname === "/ci_test")
describe.skipIf(!enabled)(
  "conversation intelligence reports on isolated PostgreSQL",
  () => {
    const ownerId = createId(),
      workspaceId = createId(),
      contactId = createId(),
      inboxId = createId(),
      contactInboxId = createId(),
      conversationId = createId()
    let verifiedDatabase = false
    beforeAll(async () => {
      const { rows } = await db.execute<{ name: string }>(
        sql`SELECT current_database() AS name`,
      )
      expect(rows[0]?.name).toEqual(disposable ? expected : "ci_test")
      verifiedDatabase = true
      await db
        .insert(userModel)
        .values({ id: ownerId, email: `ci-${ownerId}@example.test` })
      await db
        .insert(workspaceModel)
        .values({ id: workspaceId, ownerId, name: "CI isolated test" })
      await db.insert(workspaceMemberModel).values({
        workspaceId,
        userId: ownerId,
        role: "owner",
        permissions: FULL_WORKSPACE_MEMBER_PERMISSIONS,
      })
      await db.insert(contactModel).values({ id: contactId, workspaceId })
      await db.insert(inboxModel).values({
        id: inboxId,
        workspaceId,
        channel: "webchat",
        name: "CI test",
        sourceId: createId(),
      })
      await db.insert(contactInboxModel).values({
        id: contactInboxId,
        originalContactId: contactId,
        contactId,
        inboxId,
        channel: "webchat",
        source: "webchat",
        sourceId: createId(),
      })
      await db
        .insert(conversationModel)
        .values({ id: conversationId, contactId, workspaceId })
    })
    afterAll(async () => {
      if (!verifiedDatabase) {
        return
      }
      await db
        .delete(messageModel)
        .where(eq(messageModel.workspaceId, workspaceId))
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, ownerId))
    })
    const accept = async (text: string) => {
      const now = new Date()
      const [message] = await db
        .insert(messageModel)
        .values({
          workspaceId,
          conversationId,
          contactInboxId,
          text,
          messageType: "incoming",
          contentType: "text",
          senderType: "contact",
          sourceId: createId(),
          createdAt: now,
          contentAttributes: {
            _conversationIntelligence: {
              acceptedAt: now.toISOString(),
              sourceSentAt: now.toISOString(),
              origin: "live",
            },
          },
        })
        .returning()
      if (!message) {
        throw new Error("Message not inserted")
      }
      return {
        message,
        job: await service.accept(message),
      }
    }
    test("loads a report from issues, commitments and findings, binding ids as one array", async () => {
      const setting = await service.updateSettings(workspaceId, {
        expectedVersion: 0,
        enabled: true,
        idleSeconds: 600,
        intents: [],
        orderedModels: [],
        reasoning: "low",
      })
      const first = await accept("My parcel never arrived, please refund")
      if (!first.job) {
        throw new Error("Expected job")
      }
      const { job } = await service.request({
        workspaceId,
        conversationId,
        episodeId: first.job.episodeId,
        expectedSourceRevision: first.job.sourceRevision,
        expectedSettingsVersion: setting.version,
        actor: `member:${ownerId}`,
      })
      const claim = await service.claim(job)
      if (claim?.status !== "claimed") {
        throw new Error("Expected claim")
      }
      const refs = ["m1"]
      const saved = await service.finish(job, claim.lease, {
        output: {
          title: "Refund",
          summary: "Parcel lost",
          outcome: "WAITING_BUSINESS",
          priority: "HIGH",
          nextAction: "Refund",
          refs,
          intents: [
            {
              label: "Refund",
              description: "Lost parcel",
              outcome: "WAITING_BUSINESS",
              refs,
            },
          ],
        },
        details: {
          issues: [
            {
              key: "lost",
              businessKey: null,
              intent: "Refund",
              title: "Lost parcel",
              outcome: "WAITING_BUSINESS",
              priority: "HIGH",
              customerConfirmed: true,
              refs,
            },
          ],
          commitments: [
            {
              key: "refund",
              issueKey: "lost",
              description: "Refund in 2 days",
              responsibleParty: null,
              dueAt: null,
              refs,
            },
          ],
          sentiment: "NEGATIVE",
          topics: ["delivery"],
          findings: [
            {
              code: "CUSTOMER_COMPLAINT",
              title: "Lost parcel",
              reason: "Never arrived",
              priority: "HIGH",
              status: "OPEN",
              suggestedAction: null,
              refs,
            },
          ],
          evaluations: [],
          improvements: [],
        },
        model: "test/adapter",
        usage: { inputTokens: 10, outputTokens: 20 },
      })
      if (!saved) {
        throw new Error("Expected analysis")
      }
      const { rows } = await db.execute<{ priority: string | null }>(
        sql`SELECT "attentionPriority"::text AS priority FROM "ConversationEpisode" WHERE "workspaceId" = ${workspaceId}`,
      )
      expect(rows).toEqual([{ priority: "HIGH" }])

      const to = new Date(Date.now() + 60_000)
      const from = new Date(to.getTime() - 7 * 86_400_000)
      const window = {
        workspaceId,
        previousFrom: new Date(from.getTime() - 7 * 86_400_000),
        from,
        to,
        timezone: "UTC",
      }
      const metrics = await intelligenceReportRepository.aggregate(
        window,
        new Date(),
      )
      for (const metric of ["O6", "I8", "C6", "O2", "O7", "B4"]) {
        expect(
          metrics.find((row) => row.metric === metric && row.current),
          metric,
        ).toBeDefined()
      }

      // More ids than PostgreSQL's 65,535 bind parameters: one array parameter.
      const ids = Array.from({ length: 70_000 }, (_, index) =>
        String(9_000_000_000 + index),
      )
      const sources = await intelligenceReportRepository.analysisSources(
        window,
        [...ids, saved.id],
      )
      expect(sources.map((row) => row.id)).toEqual([saved.id])

      const report = await intelligenceReports.get({ workspaceId, from, to })
      const findings = report.cards.find((card) => card.id === "B4")
      expect(findings?.rows).toEqual([
        expect.objectContaining({
          conversationId,
          findingCode: "CUSTOMER_COMPLAINT",
          findingTitle: "Lost parcel",
        }),
      ])

      const data = {
        episodes: await db
          .select()
          .from(conversationEpisodeModel)
          .where(eq(conversationEpisodeModel.workspaceId, workspaceId)),
        analyses: await db
          .select()
          .from(conversationAnalysisModel)
          .where(eq(conversationAnalysisModel.workspaceId, workspaceId)),
        commitments: await db
          .select()
          .from(customerCommitmentModel)
          .where(eq(customerCommitmentModel.workspaceId, workspaceId)),
        events: await db
          .select()
          .from(customerIssueEventModel)
          .where(eq(customerIssueEventModel.workspaceId, workspaceId)),
        issues: await db
          .select()
          .from(customerIssueModel)
          .where(eq(customerIssueModel.workspaceId, workspaceId)),
        occurrences: [],
      }
      const expectedCards = reference(
        data,
        from,
        to,
        report.timezone,
        report.updatedAt,
      )
      const prior = reference(
        data,
        report.previousFrom,
        from,
        report.timezone,
        report.updatedAt,
      )
      expect(report.cards.map(({ change, ...card }) => card)).toEqual(
        expectedCards.map((card, index) => ({
          ...card,
          previous: card.basis === "current" ? null : prior[index]?.value,
        })),
      )
      const [analysis] = data.analyses
      const [promise] = data.commitments
      if (!(analysis?.details && promise)) {
        throw new Error("Fixture missing")
      }
      const details = analysis.details
      await db.insert(conversationAnalysisModel).values({
        ...analysis,
        id: createId(),
        versionNo: 2,
        sourceRevision: 2,
        analyzedAt: new Date(),
        details: {
          ...details,
          findings: details.findings.flatMap((item) => [
            item,
            { ...item, title: "Another parcel" },
          ]),
        },
      })
      const request = {
        workspaceId,
        from,
        to,
        limit: 1,
        sort: "findingTitle" as const,
        ascending: true,
      }
      const firstPage = await intelligenceReports.findings(request)
      expect(firstPage.rows[0]?.findingTitle).toBe("Another parcel")
      expect(firstPage.nextCursor).toBeTruthy()
      const nextPage = await intelligenceReports.findings({
        ...request,
        cursor: firstPage.nextCursor ?? undefined,
      })
      expect(nextPage.rows[0]?.findingTitle).toBe("Lost parcel")
      expect(nextPage.nextCursor).toBeNull()
      expect(nextPage.rows[0]?.rowId).not.toEqual(firstPage.rows[0]?.rowId)
      expect(
        (
          await intelligenceReports.findings({
            ...request,
            inboxIds: [createId()],
          })
        ).rows,
      ).toEqual([])
      expect(
        (
          await intelligenceReports.findings({
            ...request,
            scope: { chatScope: "assigned", userId: ownerId, teamIds: [] },
          })
        ).rows,
      ).toEqual([])
      const values = async () => {
        const result = await intelligenceReports.get({
          workspaceId,
          from,
          to,
          summaryOnly: true,
        })
        return Object.fromEntries(
          result.cards.map((card) => [card.id, card.value]),
        )
      }
      expect(await values()).toMatchObject({ O1: 1, B4: 2 })
      await db.insert(customerIssueEventModel).values({
        workspaceId,
        issueId: promise.issueId,
        type: "DETECTED",
        operationId: createId(),
        actor: "test",
        reason: "removed",
        payload: { analysisId: createId(), outcomeAfter: "RESOLVED" },
      })
      expect(await values()).toMatchObject({ O3: 0, I6: 0 })
      await db
        .update(customerCommitmentModel)
        .set({ state: "VERIFIED", verifiedAt: new Date() })
        .where(eq(customerCommitmentModel.id, promise.id))
      for (const [chat, referenceId, count] of [
        [conversationId, "m1", 1],
        [conversationId, "m2", 0],
        [createId(), "m1", 0],
        [conversationId, null, 0],
      ] as const) {
        await db.insert(customerIssueEventModel).values({
          workspaceId,
          commitmentId: promise.id,
          type: "VERIFY",
          operationId: createId(),
          actor: "test",
          reason: "verified",
          payload: {
            conversationId: chat,
            request: referenceId
              ? { evidence: { analysisId: saved.id, referenceId } }
              : null,
          },
        })
        expect((await values()).C2).toBe(count)
      }
      await db
        .update(messageModel)
        .set({ text: "Edited" })
        .where(eq(messageModel.workspaceId, workspaceId))
      expect((await intelligenceReports.findings(request)).rows).toEqual([])
      expect(
        (
          await intelligenceReports.export({
            workspaceId,
            from,
            to,
            cardIds: ["B4"],
          })
        ).content,
      ).not.toContain("Lost parcel")
      await service.reconcileConversation({ workspaceId, conversationId })
      await service.reconcileConversation({ workspaceId, conversationId })
      expect(await values()).toMatchObject({ O1: 0, B4: 0, C2: 1, C3: 0 })
      await expect(
        intelligenceReports.findings({
          ...request,
          cursor: firstPage.nextCursor ?? undefined,
        }),
      ).rejects.toMatchObject({ data: { reason: "conflict" } })
    })
  },
)
