// @vitest-environment node

/**
 * `Conversation.inboxStateChangedAt` writers of the database layer against a
 * real Postgres: the claim helpers, `unassignUserBatch` and `unassignInboxTeams`.
 * The fixture is committed and deleted again in `afterAll` (workspace deletion
 * cascades to contact, conversation and inbox team).
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import { unassignInboxTeams } from "../../src/repositories/conversation/inbox-state"
import {
  assignTargetIfUnassigned,
  assignUserIfUnassigned,
  unassignUserBatch,
} from "../../src/repositories/conversation/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const FUTURE = new Date("2099-01-01T00:00:00.000Z")

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

describe.skipIf(!databaseUrl)(
  "Conversation.inboxStateChangedAt writers against Postgres",
  () => {
    let client: Client
    let dbA: ReturnType<typeof createDatabase>
    let workspaceId: string
    let otherWorkspaceId: string
    let ownerId: string
    const createdUserIds: string[] = []
    let stamp: string

    const newConversation = async (
      values: Partial<typeof schema.conversationModel.$inferInsert> = {},
      inWorkspaceId: string = workspaceId,
    ): Promise<string> => {
      const [contact] = await dbA
        .insert(schema.contactModel)
        .values({ workspaceId: inWorkspaceId })
        .returning({ id: schema.contactModel.id })
      const [conversation] = await dbA
        .insert(schema.conversationModel)
        .values({
          workspaceId: inWorkspaceId,
          contactId: contact.id,
          ...values,
        })
        .returning({ id: schema.conversationModel.id })
      return conversation.id
    }

    const stampOf = async (id: string): Promise<Date | null> => {
      const row = await dbA.query.conversationModel.findFirst({
        where: { id },
        columns: { inboxStateChangedAt: true },
      })
      return row?.inboxStateChangedAt ?? null
    }

    // Fresh users and teams per test: the batch writers count every row of an
    // assignee, so a shared one would carry rows of earlier tests.
    const newUser = async (): Promise<string> => {
      const [user] = await dbA
        .insert(schema.userModel)
        .values({ email: `isc-${Math.random()}-${stamp}@example.test` })
        .returning({ id: schema.userModel.id })
      createdUserIds.push(user.id)
      return user.id
    }

    const newTeam = async (inWorkspaceId: string = workspaceId) => {
      const [team] = await dbA
        .insert(schema.inboxTeamModel)
        .values({
          name: `isc-team-${Math.random()}`,
          workspaceId: inWorkspaceId,
        })
        .returning({ id: schema.inboxTeamModel.id })
      return team.id
    }

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
      dbA = createDatabase(client)
      stamp = `${Date.now()}-${Math.random()}`
      ownerId = await newUser()
      const insertWorkspace = async (name: string): Promise<string> => {
        const [workspace] = await dbA
          .insert(schema.workspaceModel)
          .values({ name, ownerId })
          .returning({ id: schema.workspaceModel.id })
        return workspace.id
      }
      workspaceId = await insertWorkspace("isc-a")
      otherWorkspaceId = await insertWorkspace("isc-b")
    })

    afterAll(async () => {
      for (const id of [workspaceId, otherWorkspaceId]) {
        await dbA
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, id))
      }
      for (const id of createdUserIds) {
        await dbA.delete(schema.userModel).where(eq(schema.userModel.id, id))
      }
      await client.end()
    })

    describe("claim helpers", () => {
      test("assignUserIfUnassigned stamps a claimed conversation", async () => {
        const userId = await newUser()
        const id = await newConversation()
        const before = Date.now()

        const claimed = await assignUserIfUnassigned(
          { workspaceId, conversationId: id, userId },
          dbA,
        )

        expect(claimed).toHaveLength(1)
        const stamp = await stampOf(id)
        expect(stamp?.getTime()).toBeGreaterThanOrEqual(before - 2000)
      })

      test("assignUserIfUnassigned leaves a lost claim unstamped", async () => {
        const userId = await newUser()
        const otherUserId = await newUser()
        const id = await newConversation({ assignedUserId: otherUserId })

        const claimed = await assignUserIfUnassigned(
          { workspaceId, conversationId: id, userId },
          dbA,
        )

        expect(claimed).toHaveLength(0)
        expect(await stampOf(id)).toBeNull()
      })

      test("assignUserIfUnassigned never moves the stamp backwards", async () => {
        const userId = await newUser()
        const id = await newConversation({ inboxStateChangedAt: FUTURE })

        await assignUserIfUnassigned(
          { workspaceId, conversationId: id, userId },
          dbA,
        )

        expect((await stampOf(id))?.getTime()).toBe(FUTURE.getTime())
      })

      test("assignUserIfUnassigned is scoped to the workspace", async () => {
        const userId = await newUser()
        const id = await newConversation()

        const claimed = await assignUserIfUnassigned(
          { workspaceId: otherWorkspaceId, conversationId: id, userId },
          dbA,
        )

        expect(claimed).toHaveLength(0)
        expect(await stampOf(id)).toBeNull()
      })

      test("assignTargetIfUnassigned stamps a team claim", async () => {
        const teamId = await newTeam()
        const id = await newConversation()

        const claimed = await assignTargetIfUnassigned(
          {
            workspaceId,
            conversationId: id,
            assignedInboxTeamId: teamId,
          },
          dbA,
        )

        expect(claimed).toHaveLength(1)
        expect(await stampOf(id)).not.toBeNull()
      })

      test("assignTargetIfUnassigned stamps a user claim", async () => {
        const userId = await newUser()
        const id = await newConversation()

        await assignTargetIfUnassigned(
          { workspaceId, conversationId: id, assignedUserId: userId },
          dbA,
        )

        expect(await stampOf(id)).not.toBeNull()
      })

      test("assignTargetIfUnassigned claiming no target changes nothing", async () => {
        const id = await newConversation()

        await assignTargetIfUnassigned({ workspaceId, conversationId: id }, dbA)

        expect(await stampOf(id)).toBeNull()
      })

      test("assignTargetIfUnassigned leaves a lost claim unstamped", async () => {
        const userId = await newUser()
        const otherTeamId = await newTeam()
        const id = await newConversation({ assignedInboxTeamId: otherTeamId })

        const claimed = await assignTargetIfUnassigned(
          { workspaceId, conversationId: id, assignedUserId: userId },
          dbA,
        )

        expect(claimed).toHaveLength(0)
        expect(await stampOf(id)).toBeNull()
      })
    })

    describe("unassignUserBatch", () => {
      test("stamps the unassigned conversations only", async () => {
        const userId = await newUser()
        const otherUserId = await newUser()
        const own = await newConversation({ assignedUserId: userId })
        const others = await newConversation({ assignedUserId: otherUserId })
        const unassigned = await newConversation()

        const count = await unassignUserBatch(userId, 100, dbA)

        expect(count).toBe(1)
        expect(await stampOf(own)).not.toBeNull()
        expect(await stampOf(others)).toBeNull()
        expect(await stampOf(unassigned)).toBeNull()
        const row = await dbA.query.conversationModel.findFirst({
          where: { id: own },
          columns: { assignedUserId: true },
        })
        expect(row?.assignedUserId).toBeNull()
      })

      test("keeps a later stamp", async () => {
        const otherUserId = await newUser()
        const id = await newConversation({
          assignedUserId: otherUserId,
          inboxStateChangedAt: FUTURE,
        })

        await unassignUserBatch(otherUserId, 100, dbA)

        expect((await stampOf(id))?.getTime()).toBe(FUTURE.getTime())
      })
    })

    describe("unassignInboxTeams", () => {
      test("unassigns and stamps the team's conversations only", async () => {
        const teamId = await newTeam()
        const otherTeamId = await newTeam()
        const inTeam = await newConversation({ assignedInboxTeamId: teamId })
        const inOtherTeam = await newConversation({
          assignedInboxTeamId: otherTeamId,
        })
        const unassigned = await newConversation()

        const count = await unassignInboxTeams(
          { workspaceId, inboxTeamIds: [teamId] },
          dbA,
        )

        expect(count).toBe(1)
        expect(await stampOf(inTeam)).not.toBeNull()
        expect(await stampOf(inOtherTeam)).toBeNull()
        expect(await stampOf(unassigned)).toBeNull()
        const row = await dbA.query.conversationModel.findFirst({
          where: { id: inTeam },
          columns: { assignedInboxTeamId: true },
        })
        expect(row?.assignedInboxTeamId).toBeNull()
      })

      test("handles several teams in one statement", async () => {
        const teamId = await newTeam()
        const otherTeamId = await newTeam()
        const a = await newConversation({ assignedInboxTeamId: teamId })
        const b = await newConversation({ assignedInboxTeamId: otherTeamId })

        const count = await unassignInboxTeams(
          { workspaceId, inboxTeamIds: [teamId, otherTeamId] },
          dbA,
        )

        expect(count).toBe(2)
        expect(await stampOf(a)).not.toBeNull()
        expect(await stampOf(b)).not.toBeNull()
      })

      test("ignores a team id of another workspace", async () => {
        const foreignTeamId = await newTeam(otherWorkspaceId)
        const foreign = await newConversation(
          { assignedInboxTeamId: foreignTeamId },
          otherWorkspaceId,
        )

        const count = await unassignInboxTeams(
          { workspaceId, inboxTeamIds: [foreignTeamId] },
          dbA,
        )

        expect(count).toBe(0)
        expect(await stampOf(foreign)).toBeNull()
      })

      test("does nothing for an empty list", async () => {
        expect(
          await unassignInboxTeams({ workspaceId, inboxTeamIds: [] }, dbA),
        ).toBe(0)
      })

      test("keeps a later stamp", async () => {
        const teamId = await newTeam()
        const id = await newConversation({
          assignedInboxTeamId: teamId,
          inboxStateChangedAt: FUTURE,
        })

        await unassignInboxTeams({ workspaceId, inboxTeamIds: [teamId] }, dbA)

        expect((await stampOf(id))?.getTime()).toBe(FUTURE.getTime())
      })
    })
  },
)
