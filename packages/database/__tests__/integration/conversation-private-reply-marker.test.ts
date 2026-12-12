// @vitest-environment node

/**
 * The `Conversation.privateReplyAt` writers against a real Postgres. The
 * concurrency case needs two committed connections, so the fixture is committed
 * and deleted again in `afterAll` (workspace deletion cascades).
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import {
  clearPrivateReplyAttempt,
  tryMarkPrivateReply,
} from "../../src/repositories/conversation/private-reply"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const T0 = new Date("2026-10-18T09:00:00.000Z")
const at = (offsetSeconds: number): Date =>
  new Date(T0.getTime() + offsetSeconds * 1000)

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

describe.skipIf(!databaseUrl)(
  "conversation private reply marker against Postgres",
  () => {
    let clientA: Client
    let clientB: Client
    let dbA: ReturnType<typeof createDatabase>
    let dbB: ReturnType<typeof createDatabase>
    let workspaceId: string
    let otherWorkspaceId: string
    let ownerId: string

    const newConversation = async (
      values: Partial<typeof schema.conversationModel.$inferInsert> = {},
    ): Promise<string> => {
      const [contact] = await dbA
        .insert(schema.contactModel)
        .values({ workspaceId })
        .returning({ id: schema.contactModel.id })
      const [conversation] = await dbA
        .insert(schema.conversationModel)
        .values({
          workspaceId,
          contactId: contact.id,
          sourceId: "post-1",
          ...values,
        })
        .returning({ id: schema.conversationModel.id })
      return conversation.id
    }

    const marker = async (id: string): Promise<number | null> => {
      const row = await dbA.query.conversationModel.findFirst({
        where: { id },
        columns: { privateReplyAt: true },
      })
      return row?.privateReplyAt?.getTime() ?? null
    }

    beforeAll(async () => {
      clientA = new Client({ connectionString: databaseUrl as string })
      clientB = new Client({ connectionString: databaseUrl as string })
      await Promise.all([clientA.connect(), clientB.connect()])
      dbA = createDatabase(clientA)
      dbB = createDatabase(clientB)
      const [owner] = await dbA
        .insert(schema.userModel)
        .values({
          email: `pr-marker-${Date.now()}-${Math.random()}@example.test`,
        })
        .returning({ id: schema.userModel.id })
      ownerId = owner.id
      const [workspace] = await dbA
        .insert(schema.workspaceModel)
        .values({ name: "pr-marker-a", ownerId })
        .returning({ id: schema.workspaceModel.id })
      workspaceId = workspace.id
      const [other] = await dbA
        .insert(schema.workspaceModel)
        .values({ name: "pr-marker-b", ownerId })
        .returning({ id: schema.workspaceModel.id })
      otherWorkspaceId = other.id
    })

    afterAll(async () => {
      await dbA
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
      await dbA
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, otherWorkspaceId))
      await dbA.delete(schema.userModel).where(eq(schema.userModel.id, ownerId))
      await Promise.all([clientA.end(), clientB.end()])
    })

    test("marks an unmarked comment conversation and owns the marker", async () => {
      const id = await newConversation()
      const owned = await tryMarkPrivateReply(
        { workspaceId, conversationId: id, attemptAt: at(10) },
        dbA,
      )
      expect(owned).toBe(true)
      expect(await marker(id)).toBe(at(10).getTime())
    })

    test("an already marked row is not overwritten and the attempt does not own it", async () => {
      const id = await newConversation({ privateReplyAt: at(1) })
      const owned = await tryMarkPrivateReply(
        { workspaceId, conversationId: id, attemptAt: at(50) },
        dbA,
      )
      expect(owned).toBe(false)
      expect(await marker(id)).toBe(at(1).getTime())
    })

    test("never matches a direct conversation, an email thread or another workspace", async () => {
      const dm = await newConversation({ sourceId: null })
      const email = await newConversation({ sourceId: "email:thread-1" })
      const comment = await newConversation()
      expect(
        await tryMarkPrivateReply(
          { workspaceId, conversationId: dm, attemptAt: at(1) },
          dbA,
        ),
      ).toBe(false)
      expect(
        await tryMarkPrivateReply(
          { workspaceId, conversationId: email, attemptAt: at(1) },
          dbA,
        ),
      ).toBe(false)
      expect(
        await tryMarkPrivateReply(
          {
            workspaceId: otherWorkspaceId,
            conversationId: comment,
            attemptAt: at(1),
          },
          dbA,
        ),
      ).toBe(false)
      expect(await marker(dm)).toBeNull()
      expect(await marker(email)).toBeNull()
      expect(await marker(comment)).toBeNull()
    })

    test("two concurrent first attempts: exactly one owns the marker", async () => {
      const id = await newConversation()
      const [first, second] = await Promise.all([
        tryMarkPrivateReply(
          { workspaceId, conversationId: id, attemptAt: at(20) },
          dbA,
        ),
        tryMarkPrivateReply(
          { workspaceId, conversationId: id, attemptAt: at(30) },
          dbB,
        ),
      ])
      expect([first, second].filter(Boolean)).toHaveLength(1)
      expect(await marker(id)).toBe((first ? at(20) : at(30)).getTime())
    })

    test("clear removes only the marker holding the attempt's own timestamp", async () => {
      const id = await newConversation()
      await tryMarkPrivateReply(
        { workspaceId, conversationId: id, attemptAt: at(10) },
        dbA,
      )

      expect(
        await clearPrivateReplyAttempt(
          { workspaceId, conversationId: id, attemptAt: at(99) },
          dbA,
        ),
      ).toBe(false)
      expect(await marker(id)).toBe(at(10).getTime())

      expect(
        await clearPrivateReplyAttempt(
          {
            workspaceId: otherWorkspaceId,
            conversationId: id,
            attemptAt: at(10),
          },
          dbA,
        ),
      ).toBe(false)
      expect(await marker(id)).toBe(at(10).getTime())

      expect(
        await clearPrivateReplyAttempt(
          { workspaceId, conversationId: id, attemptAt: at(10) },
          dbA,
        ),
      ).toBe(true)
      expect(await marker(id)).toBeNull()
    })

    test("a retried clear is a no-op and a later attempt can mark again", async () => {
      const id = await newConversation()
      await tryMarkPrivateReply(
        { workspaceId, conversationId: id, attemptAt: at(10) },
        dbA,
      )
      const clear = { workspaceId, conversationId: id, attemptAt: at(10) }
      expect(await clearPrivateReplyAttempt(clear, dbA)).toBe(true)
      expect(await clearPrivateReplyAttempt(clear, dbA)).toBe(false)
      expect(
        await tryMarkPrivateReply(
          { workspaceId, conversationId: id, attemptAt: at(40) },
          dbA,
        ),
      ).toBe(true)
      expect(await marker(id)).toBe(at(40).getTime())
    })

    test("documented residual risk: a re-assert that runs before the owner's clear changes nothing", async () => {
      const id = await newConversation()
      await tryMarkPrivateReply(
        { workspaceId, conversationId: id, attemptAt: at(10) },
        dbA,
      )
      // The non-owner was accepted and re-asserts (the same compare-and-set)
      // while the owner's marker is set.
      await tryMarkPrivateReply(
        { workspaceId, conversationId: id, attemptAt: at(20) },
        dbA,
      )
      // The owner's send is then proven rejected and clears its marker.
      await clearPrivateReplyAttempt(
        { workspaceId, conversationId: id, attemptAt: at(10) },
        dbA,
      )
      expect(await marker(id)).toBeNull()
    })
  },
)
