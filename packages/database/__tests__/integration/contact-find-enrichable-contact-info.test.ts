// @vitest-environment node

/**
 * `contactRepository.findEnrichableContactInfo` against a real Postgres: which
 * contact inboxes still lack a phone or an email, with the phone judged by the
 * same `phoneAutoFillableSql` rule the writer uses, and the lookup scoped by
 * workspace and inbox. The fixture is committed and deleted in `afterAll`.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { eq, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import { contactRepository } from "../../src/repositories/contact/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)(
  "contactRepository.findEnrichableContactInfo",
  () => {
    let client: Client
    let db: ReturnType<typeof createDatabase>
    let userIds: string[] = []
    let workspaceId: string
    let inboxId: string
    let otherInboxId: string
    let otherWorkspaceId: string
    let otherWorkspaceInboxId: string
    const createDatabase = (c: Client) =>
      drizzle({ client: c, schema, relations })
    const suffix = `${Date.now()}-${Math.random()}`

    const newWorkspace = async (name: string) => {
      const [owner] = await db
        .insert(schema.userModel)
        .values({ email: `${name}-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      userIds.push(owner.id)
      const [workspace] = await db
        .insert(schema.workspaceModel)
        .values({ name, ownerId: owner.id })
        .returning({ id: schema.workspaceModel.id })
      const inbox = await newInbox(workspace.id, `${name}-a`)
      return { workspaceId: workspace.id, inboxId: inbox }
    }

    const newInbox = async (workspace: string, name: string) => {
      const [inbox] = await db
        .insert(schema.inboxModel)
        .values({
          name,
          channel: "whatsapp",
          sourceId: `${name}-${suffix}`,
          workspaceId: workspace,
        })
        .returning({ id: schema.inboxModel.id })
      return inbox.id
    }

    /** A contact in `workspace` with a contact inbox in `inbox`; returns the contact inbox id. */
    const newContactInbox = async (
      workspace: string,
      inbox: string,
      contact: Partial<typeof schema.contactModel.$inferInsert> = {},
    ) => {
      const [row] = await db
        .insert(schema.contactModel)
        .values({ workspaceId: workspace, ...contact })
        .returning({ id: schema.contactModel.id })
      const [contactInbox] = await db
        .insert(schema.contactInboxModel)
        .values({
          originalContactId: row.id,
          contactId: row.id,
          inboxId: inbox,
          channel: "whatsapp",
          source: "whatsapp",
          sourceId: `src-${row.id}`,
        })
        .returning({ id: schema.contactInboxModel.id })
      return { contactId: row.id, contactInboxId: contactInbox.id }
    }

    const lookup = async (ids: string[], scope = { workspaceId, inboxId }) =>
      new Map(
        (
          await contactRepository.findEnrichableContactInfo(
            { ...scope, contactInboxIds: ids },
            db,
          )
        ).map((row) => [row.contactInboxId, row]),
      )

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
      db = createDatabase(client)
      const main = await newWorkspace("fec-main")
      workspaceId = main.workspaceId
      inboxId = main.inboxId
      otherInboxId = await newInbox(workspaceId, "fec-main-b")
      const other = await newWorkspace("fec-other")
      otherWorkspaceId = other.workspaceId
      otherWorkspaceInboxId = other.inboxId
    })

    afterAll(async () => {
      await db.execute(
        sql`DELETE FROM "ContactInfoCapture" WHERE "workspaceId" IN (${workspaceId}::bigint, ${otherWorkspaceId}::bigint)`,
      )
      for (const id of [workspaceId, otherWorkspaceId]) {
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, id))
      }
      for (const id of userIds) {
        await db.delete(schema.userModel).where(eq(schema.userModel.id, id))
      }
      userIds = []
      await client.end()
    })

    test("a contact with neither phone nor email lacks both", async () => {
      const { contactInboxId } = await newContactInbox(workspaceId, inboxId)

      const found = await lookup([contactInboxId])

      expect(found.get(contactInboxId)).toMatchObject({
        phoneNumber: true,
        email: true,
      })
    })

    test("a contact with a phone lacks only the email, and one with both lacks nothing", async () => {
      const phoneOnly = await newContactInbox(workspaceId, inboxId, {
        phoneNumber: "+84900000001",
      })
      const complete = await newContactInbox(workspaceId, inboxId, {
        phoneNumber: "+84900000002",
        email: "x@y.co",
      })

      const found = await lookup([
        phoneOnly.contactInboxId,
        complete.contactInboxId,
      ])

      expect(found.get(phoneOnly.contactInboxId)).toMatchObject({
        phoneNumber: false,
        email: true,
      })
      expect(found.get(complete.contactInboxId)).toMatchObject({
        phoneNumber: false,
        email: false,
      })
    })

    test("a phone cleared on purpose is not a gap, even though it is empty", async () => {
      const cleared = await newContactInbox(workspaceId, inboxId, {
        phoneNumberClearedAt: new Date(),
        email: "z@y.co",
      })

      const found = await lookup([cleared.contactInboxId])

      expect(found.get(cleared.contactInboxId)).toMatchObject({
        phoneNumber: false,
        email: false,
      })
    })

    test("a phone the contact once had (a capture row) is not a gap", async () => {
      const captured = await newContactInbox(workspaceId, inboxId)
      await db.execute(sql`
      INSERT INTO "ContactInfoCapture"
        ("workspaceId", "sourceType", "sourceId", "infoType", "contactId",
         "contactInboxId", "inboxId", "conversationId", "createdAt")
      VALUES (${workspaceId}::bigint, 'broadcast', ${captured.contactId}::bigint, 'phone',
        ${captured.contactId}::bigint, ${captured.contactInboxId}::bigint, ${inboxId}::bigint, 1, now())
    `)

      const found = await lookup([captured.contactInboxId])

      expect(found.get(captured.contactInboxId)).toMatchObject({
        phoneNumber: false,
        email: true,
      })
    })

    test("a contact inbox of another inbox or another workspace is absent", async () => {
      const inOtherInbox = await newContactInbox(workspaceId, otherInboxId)
      const inOtherWorkspace = await newContactInbox(
        otherWorkspaceId,
        otherWorkspaceInboxId,
      )

      const found = await lookup([
        inOtherInbox.contactInboxId,
        inOtherWorkspace.contactInboxId,
      ])

      expect(found.size).toBe(0)
    })

    test("a contact inbox whose contact belongs to another workspace is absent", async () => {
      // The inbox is in this workspace, the contact is not: scoped through the contact.
      const [foreignContact] = await db
        .insert(schema.contactModel)
        .values({ workspaceId: otherWorkspaceId })
        .returning({ id: schema.contactModel.id })
      const [contactInbox] = await db
        .insert(schema.contactInboxModel)
        .values({
          originalContactId: foreignContact.id,
          contactId: foreignContact.id,
          inboxId,
          channel: "whatsapp",
          source: "whatsapp",
          sourceId: `foreign-${foreignContact.id}`,
        })
        .returning({ id: schema.contactInboxModel.id })

      const found = await lookup([contactInbox.id])

      expect(found.size).toBe(0)
    })

    test("an empty list answers an empty list without a query", async () => {
      expect(await lookup([])).toEqual(new Map())
    })

    test("answers a whole group in one call", async () => {
      const rows = await Promise.all(
        Array.from({ length: 5 }, () => newContactInbox(workspaceId, inboxId)),
      )

      const found = await lookup(rows.map((row) => row.contactInboxId))

      expect(found.size).toBe(5)
    })
  },
)
