// @vitest-environment node

/**
 * Service-level writers of `Conversation.inboxStateChangedAt` on a real
 * Postgres: archive / unarchive, assignment, the claim helper and inbox-team
 * deletion. A write that leaves the state as it was (archiving an archived
 * conversation, assigning the same target) must not move the stamp. The
 * database-layer claim helpers are covered by
 * `packages/database/__tests__/integration/conversation-inbox-state-changed.test.ts`.
 *
 * Commits for real, so each test deletes its workspace and users afterwards.
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  contactModel,
  conversationModel,
  inboxTeamModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../../src/platform/realtime-broadcast", () => ({
  queueWorkspaceRealtimeEvent: vi.fn().mockResolvedValue(undefined),
  enqueueWorkspaceMemberRealtimeConnectionRevocationRetry: vi
    .fn()
    .mockResolvedValue(undefined),
}))

const { conversationService } = await import("../../src/conversation/service")
const { inboxTeamService } = await import(
  "../../src/enterprise/inbox-team/service"
)
const { threadControlService } = await import(
  "../../src/thread-control/service"
)

const databaseUrl = realDatabaseUrl()

const triggerContext = {
  triggerSource: "api",
  triggerHandler: "inbox-state-test",
  triggerType: "test",
}

describe.skipIf(!databaseUrl)("inboxStateChangedAt service writers", () => {
  const created: { workspaceId: string; userIds: string[] }[] = []

  beforeEach(() => {
    vi.spyOn(conversationService, "invalidate").mockResolvedValue(undefined)
    vi.spyOn(
      conversationService as unknown as {
        publishAssignmentChanges: () => Promise<void>
      },
      "publishAssignmentChanges",
    ).mockResolvedValue(undefined)
    // The audit recorder is registered by the app, not by this suite.
    vi.spyOn(
      inboxTeamService as unknown as { audit: () => Promise<void> },
      "audit",
    ).mockResolvedValue(undefined)
    vi.spyOn(
      threadControlService,
      "releaseOwnedThreadsForContacts",
    ).mockResolvedValue(undefined)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const { workspaceId, userIds } of created.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      for (const id of userIds) {
        await db.delete(userModel).where(eq(userModel.id, id))
      }
    }
  })

  const seed = async () => {
    const suffix = createId()
    const users = await db
      .insert(userModel)
      .values([
        { email: `isc-owner-${suffix}@example.test` },
        { email: `isc-agent-${suffix}@example.test` },
      ])
      .returning({ id: userModel.id })
    const [owner, agent] = users
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `isc-${suffix}`, ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    created.push({
      workspaceId: workspace.id,
      userIds: users.map((user) => user.id),
    })
    const [team] = await db
      .insert(inboxTeamModel)
      .values({ name: `team-${suffix}`, workspaceId: workspace.id })
      .returning({ id: inboxTeamModel.id })
    return { workspaceId: workspace.id, agentId: agent.id, teamId: team.id }
  }

  const newConversation = async (
    workspaceId: string,
    values: Partial<typeof conversationModel.$inferInsert> = {},
  ) => {
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId })
      .returning({ id: contactModel.id })
    const [conversation] = await db
      .insert(conversationModel)
      .values({ workspaceId, contactId: contact.id, ...values })
      .returning({
        id: conversationModel.id,
        contactId: conversationModel.contactId,
      })
    return conversation
  }

  const read = async (id: string) =>
    await db.query.conversationModel.findFirst({
      where: { id },
      columns: {
        inboxStateChangedAt: true,
        archivedAt: true,
        assignedUserId: true,
        assignedInboxTeamId: true,
      },
    })

  const clearStamp = async (id: string) => {
    await db
      .update(conversationModel)
      .set({ inboxStateChangedAt: null })
      .where(eq(conversationModel.id, id))
  }

  describe("updateArchived", () => {
    test("archiving stamps, archiving again does not", async () => {
      const s = await seed()
      const conversation = await newConversation(s.workspaceId)
      const archive = () =>
        conversationService.updateArchived({
          workspaceId: s.workspaceId,
          conversations: [conversation],
          archivedAt: new Date(),
          triggerContext,
        })

      await archive()
      expect((await read(conversation.id))?.inboxStateChangedAt).not.toBeNull()

      await clearStamp(conversation.id)
      await archive()
      const again = await read(conversation.id)
      expect(again?.archivedAt).not.toBeNull()
      expect(again?.inboxStateChangedAt).toBeNull()
    })

    test("unarchiving stamps an archived conversation and not an open one", async () => {
      const s = await seed()
      const archived = await newConversation(s.workspaceId, {
        archivedAt: new Date("2026-01-01T00:00:00.000Z"),
      })
      const open = await newConversation(s.workspaceId)

      await conversationService.unarchiveByIds({
        workspaceId: s.workspaceId,
        ids: [archived.id, open.id],
        triggerContext,
      })

      const archivedRow = await read(archived.id)
      expect(archivedRow?.archivedAt).toBeNull()
      expect(archivedRow?.inboxStateChangedAt).not.toBeNull()
      expect((await read(open.id))?.inboxStateChangedAt).toBeNull()
    })

    describe("reopenOnContactMessage", () => {
      const archivedAt = new Date("2026-01-01T00:00:00.000Z")
      const reopen = (
        workspaceId: string,
        conversation: { id: string; archivedAt: Date | null },
        messageCreatedAt: Date,
        messageDatedByPlatform = false,
      ) =>
        conversationService.reopenOnContactMessage({
          workspaceId,
          conversation,
          messageCreatedAt,
          messageDatedByPlatform,
          triggerContext,
        })

      test("a contact message newer than the archive reopens it and advances the stamp", async () => {
        const s = await seed()
        const previousStamp = new Date("2026-01-01T00:00:01.000Z")
        const conversation = await newConversation(s.workspaceId, {
          archivedAt,
          inboxStateChangedAt: previousStamp,
        })

        await reopen(
          s.workspaceId,
          { id: conversation.id, archivedAt },
          new Date("2026-02-01T00:00:00.000Z"),
        )

        const row = await read(conversation.id)
        expect(row?.archivedAt).toBeNull()
        expect(row?.inboxStateChangedAt?.getTime()).toBeGreaterThan(
          previousStamp.getTime(),
        )
      })

      test("concurrent messages reopen it once: one change is reported and stamped", async () => {
        const s = await seed()
        const conversation = await newConversation(s.workspaceId, {
          archivedAt,
        })

        await Promise.all(
          Array.from({ length: 6 }, () =>
            reopen(
              s.workspaceId,
              { id: conversation.id, archivedAt },
              new Date("2026-02-01T00:00:00.000Z"),
            ),
          ),
        )

        // `invalidate` runs only for rows the conditional UPDATE really changed.
        expect(conversationService.invalidate).toHaveBeenCalledTimes(1)
        expect((await read(conversation.id))?.archivedAt).toBeNull()
      })

      test("an open conversation, a message dated before the archive and a stale snapshot change nothing", async () => {
        const s = await seed()
        const open = await newConversation(s.workspaceId)
        const stillArchived = await newConversation(s.workspaceId, {
          archivedAt,
        })

        await reopen(
          s.workspaceId,
          { id: open.id, archivedAt: null },
          new Date("2026-02-01T00:00:00.000Z"),
        )
        await reopen(
          s.workspaceId,
          { id: stillArchived.id, archivedAt },
          new Date("2025-12-01T00:00:00.000Z"),
          true,
        )
        // The snapshot says archived, the row was already reopened.
        await reopen(
          s.workspaceId,
          { id: open.id, archivedAt },
          new Date("2026-02-01T00:00:00.000Z"),
        )

        expect((await read(open.id))?.inboxStateChangedAt).toBeNull()
        expect((await read(stillArchived.id))?.archivedAt).not.toBeNull()
        expect(conversationService.invalidate).not.toHaveBeenCalled()
      })

      test("a delayed message cannot clear an archive made after it", async () => {
        const s = await seed()
        // Snapshot (10:00) is stale: the conversation was re-archived at 10:02.
        const reArchivedAt = new Date("2026-01-01T10:02:00.000Z")
        const conversation = await newConversation(s.workspaceId, {
          archivedAt: reArchivedAt,
        })

        await reopen(
          s.workspaceId,
          {
            id: conversation.id,
            archivedAt: new Date("2026-01-01T10:00:00.000Z"),
          },
          new Date("2026-01-01T10:01:00.000Z"),
        )

        const row = await read(conversation.id)
        expect(row?.archivedAt).toEqual(reArchivedAt)
        expect(row?.inboxStateChangedAt).toBeNull()
        expect(conversationService.invalidate).not.toHaveBeenCalled()
      })

      test("the reply and SLA window is left to the message that reopens it", async () => {
        const s = await seed()
        const closedAt = new Date("2026-01-01T00:00:00.000Z")
        const conversation = await newConversation(s.workspaceId, {
          archivedAt,
          awaitingHumanReplyClosedAt: closedAt,
        })

        await reopen(
          s.workspaceId,
          { id: conversation.id, archivedAt },
          new Date("2026-02-01T00:00:00.000Z"),
        )

        const row = await db.query.conversationModel.findFirst({
          where: { id: conversation.id },
          columns: {
            awaitingHumanReplySince: true,
            awaitingHumanReplyClosedAt: true,
          },
        })
        expect(row?.awaitingHumanReplySince).toBeNull()
        expect(row?.awaitingHumanReplyClosedAt).toEqual(closedAt)
      })
    })

    test("archiveByIds is workspace-scoped", async () => {
      const s = await seed()
      const other = await seed()
      const foreign = await newConversation(other.workspaceId)

      await conversationService.archiveByIds({
        workspaceId: s.workspaceId,
        ids: [foreign.id],
        triggerContext,
      })

      const row = await read(foreign.id)
      expect(row?.archivedAt).toBeNull()
      expect(row?.inboxStateChangedAt).toBeNull()
    })
  })

  describe("updateAssignment", () => {
    test("stamps a change of assignee and not the same target again", async () => {
      const s = await seed()
      const conversation = await newConversation(s.workspaceId)
      const assign = (
        assignedUserId: string | null,
        assignedInboxTeamId: string | null,
      ) =>
        conversationService.updateAssignment({
          workspaceId: s.workspaceId,
          conversations: [conversation],
          assignedUserId,
          assignedInboxTeamId,
          triggerContext,
        })

      await assign(s.agentId, null)
      expect((await read(conversation.id))?.inboxStateChangedAt).not.toBeNull()

      await clearStamp(conversation.id)
      await assign(s.agentId, null)
      expect((await read(conversation.id))?.inboxStateChangedAt).toBeNull()

      await assign(null, s.teamId)
      expect((await read(conversation.id))?.inboxStateChangedAt).not.toBeNull()

      await clearStamp(conversation.id)
      await assign(null, null)
      const unassigned = await read(conversation.id)
      expect(unassigned?.assignedInboxTeamId).toBeNull()
      expect(unassigned?.inboxStateChangedAt).not.toBeNull()
    })

    test("unassigning an unassigned conversation changes nothing", async () => {
      const s = await seed()
      const conversation = await newConversation(s.workspaceId)

      await conversationService.updateAssignment({
        workspaceId: s.workspaceId,
        conversations: [conversation],
        assignedUserId: null,
        assignedInboxTeamId: null,
        triggerContext,
      })

      expect((await read(conversation.id))?.inboxStateChangedAt).toBeNull()
    })
  })

  describe("claimAssignmentIfUnassigned", () => {
    test("stamps a won claim and leaves a lost one alone", async () => {
      const s = await seed()
      const conversation = await newConversation(s.workspaceId)

      const first = await conversationService.claimAssignmentIfUnassigned({
        assignedId: `t_${s.teamId}`,
        conversation,
        triggerContext,
        workspaceId: s.workspaceId,
      })
      expect(first).toBe("claimed")
      expect((await read(conversation.id))?.inboxStateChangedAt).not.toBeNull()

      await clearStamp(conversation.id)
      const second = await conversationService.claimAssignmentIfUnassigned({
        assignedId: `u_${s.agentId}`,
        conversation,
        triggerContext,
        workspaceId: s.workspaceId,
      })
      expect(second).toBe("alreadyAssigned")
      expect((await read(conversation.id))?.inboxStateChangedAt).toBeNull()
    })
  })

  describe("inboxTeamService.delete", () => {
    test("unassigns the team's conversations and stamps them", async () => {
      const s = await seed()
      const [other] = await db
        .insert(inboxTeamModel)
        .values({ name: `team-b-${createId()}`, workspaceId: s.workspaceId })
        .returning({ id: inboxTeamModel.id })
      const inTeam = await newConversation(s.workspaceId, {
        assignedInboxTeamId: s.teamId,
      })
      const inOtherTeam = await newConversation(s.workspaceId, {
        assignedInboxTeamId: other.id,
      })

      await inboxTeamService.delete({
        workspaceId: s.workspaceId,
        ids: [s.teamId],
      })

      const deleted = await read(inTeam.id)
      expect(deleted?.assignedInboxTeamId).toBeNull()
      expect(deleted?.inboxStateChangedAt).not.toBeNull()
      const kept = await read(inOtherTeam.id)
      expect(kept?.assignedInboxTeamId).toBe(other.id)
      expect(kept?.inboxStateChangedAt).toBeNull()
    })
  })
})
