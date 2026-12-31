// @vitest-environment node

/**
 * `contactRepository.enrichIfNullForContactInbox` against a real Postgres: the
 * fill-if-empty of `enrichIfNull`, but resolved FROM a contact inbox inside one
 * workspace and inbox, answering which fields this call really filled. The
 * fixture is committed and deleted in `afterAll`.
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
  "contactRepository.enrichIfNullForContactInbox",
  () => {
    let client: Client
    let db: ReturnType<typeof createDatabase>
    let userIds: string[] = []
    let workspaceId: string
    let inboxId: string
    let otherInboxId: string
    let otherWorkspaceId: string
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
      return workspace.id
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
      return {
        contactId: row.id,
        contactInboxId: contactInbox.id,
        sourceId: `src-${row.id}`,
      }
    }

    const fill = (
      target: { contactInboxId: string; sourceId: string },
      values: { phoneNumber?: string; email?: string },
      scope: { workspaceId: string; inboxId: string } = {
        workspaceId,
        inboxId,
      },
    ) =>
      contactRepository.enrichIfNullForContactInbox(
        { ...scope, ...target, ...values },
        db,
      )

    const rowOf = async (id: string) =>
      await db.query.contactModel.findFirst({
        where: { id },
        columns: { phoneNumber: true, email: true },
      })

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
      db = createDatabase(client)
      workspaceId = await newWorkspace("efc-main")
      inboxId = await newInbox(workspaceId, "efc-main-a")
      otherInboxId = await newInbox(workspaceId, "efc-main-b")
      otherWorkspaceId = await newWorkspace("efc-other")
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

    test("fills an empty phone and email and says so", async () => {
      const { contactId, contactInboxId, sourceId } = await newContactInbox(
        workspaceId,
        inboxId,
      )

      const filled = await fill(
        { contactInboxId, sourceId },
        {
          phoneNumber: "+84900000001",
          email: "a@b.co",
        },
      )

      expect(filled).toEqual({
        contactId,
        phoneNumber: true,
        email: true,
      })
      expect(await rowOf(contactId)).toEqual({
        phoneNumber: "+84900000001",
        email: "a@b.co",
      })
    })

    test("never overwrites what the contact already has, and says nothing was filled", async () => {
      const { contactId, contactInboxId, sourceId } = await newContactInbox(
        workspaceId,
        inboxId,
        { phoneNumber: "+84900000002", email: "keep@b.co" },
      )

      const filled = await fill(
        { contactInboxId, sourceId },
        {
          phoneNumber: "+84911111111",
          email: "new@b.co",
        },
      )

      expect(filled).toEqual({
        contactId: null,
        phoneNumber: false,
        email: false,
      })
      expect(await rowOf(contactId)).toEqual({
        phoneNumber: "+84900000002",
        email: "keep@b.co",
      })
    })

    test("fills only the field that was empty", async () => {
      const { contactId, contactInboxId, sourceId } = await newContactInbox(
        workspaceId,
        inboxId,
        { phoneNumber: "+84900000003" },
      )

      const filled = await fill(
        { contactInboxId, sourceId },
        {
          phoneNumber: "+84922222222",
          email: "c@d.co",
        },
      )

      expect(filled).toEqual({
        contactId,
        phoneNumber: false,
        email: true,
      })
      expect(await rowOf(contactId)).toEqual({
        phoneNumber: "+84900000003",
        email: "c@d.co",
      })
    })

    test("a phone cleared on purpose stays empty while the email is still filled", async () => {
      const { contactId, contactInboxId, sourceId } = await newContactInbox(
        workspaceId,
        inboxId,
        { phoneNumberClearedAt: new Date() },
      )

      const filled = await fill(
        { contactInboxId, sourceId },
        {
          phoneNumber: "+84900000004",
          email: "e@f.co",
        },
      )

      expect(filled).toEqual({
        contactId,
        phoneNumber: false,
        email: true,
      })
      expect(await rowOf(contactId)).toEqual({
        phoneNumber: null,
        email: "e@f.co",
      })
    })

    test("a phone-only value for a cleared contact writes nothing", async () => {
      const { contactId, contactInboxId, sourceId } = await newContactInbox(
        workspaceId,
        inboxId,
        { phoneNumberClearedAt: new Date() },
      )

      const filled = await fill(
        { contactInboxId, sourceId },
        { phoneNumber: "+84900000005" },
      )

      expect(filled).toEqual({
        contactId: null,
        phoneNumber: false,
        email: false,
      })
      expect(await rowOf(contactId)).toEqual({ phoneNumber: null, email: null })
    })

    test("a value that was not given is not filled", async () => {
      const { contactId, contactInboxId, sourceId } = await newContactInbox(
        workspaceId,
        inboxId,
      )

      const filled = await fill(
        { contactInboxId, sourceId },
        { email: "only@b.co" },
      )

      expect(filled).toEqual({
        contactId,
        phoneNumber: false,
        email: true,
      })
      expect(await rowOf(contactId)).toEqual({
        phoneNumber: null,
        email: "only@b.co",
      })
    })

    test("enrichIfNull answers whether it changed the row", async () => {
      const { contactId } = await newContactInbox(workspaceId, inboxId)

      const first = await contactRepository.enrichIfNull(
        { contactId, email: "first@b.co" },
        db,
      )
      const again = await contactRepository.enrichIfNull(
        { contactId, email: "second@b.co" },
        db,
      )
      const nothingGiven = await contactRepository.enrichIfNull(
        { contactId },
        db,
      )

      expect({ first, again, nothingGiven }).toEqual({
        first: true,
        again: false,
        nothingGiven: false,
      })
      expect((await rowOf(contactId))?.email).toBe("first@b.co")
    })

    test("a contact inbox of the same inbox with another sourceId writes nothing", async () => {
      const { contactId, contactInboxId } = await newContactInbox(
        workspaceId,
        inboxId,
      )

      const filled = await fill(
        { contactInboxId, sourceId: "another-conversation-participant" },
        { phoneNumber: "+84900000009", email: "o@p.co" },
      )

      expect(filled).toEqual({
        contactId: null,
        phoneNumber: false,
        email: false,
      })
      expect(await rowOf(contactId)).toEqual({ phoneNumber: null, email: null })
    })

    test("a contact inbox of another inbox writes nothing", async () => {
      const { contactId, contactInboxId, sourceId } = await newContactInbox(
        workspaceId,
        otherInboxId,
      )

      const filled = await fill(
        { contactInboxId, sourceId },
        {
          phoneNumber: "+84900000006",
          email: "g@h.co",
        },
      )

      expect(filled).toEqual({
        contactId: null,
        phoneNumber: false,
        email: false,
      })
      expect(await rowOf(contactId)).toEqual({ phoneNumber: null, email: null })
    })

    test("another workspace's scope writes nothing", async () => {
      const { contactId, contactInboxId, sourceId } = await newContactInbox(
        workspaceId,
        inboxId,
      )

      const filled = await fill(
        { contactInboxId, sourceId },
        { phoneNumber: "+84900000007", email: "i@j.co" },
        { workspaceId: otherWorkspaceId, inboxId },
      )

      expect(filled).toEqual({
        contactId: null,
        phoneNumber: false,
        email: false,
      })
      expect(await rowOf(contactId)).toEqual({ phoneNumber: null, email: null })
    })

    test("a contact of another workspace behind this inbox's contact inbox writes nothing", async () => {
      const [foreign] = await db
        .insert(schema.contactModel)
        .values({ workspaceId: otherWorkspaceId })
        .returning({ id: schema.contactModel.id })
      const [contactInbox] = await db
        .insert(schema.contactInboxModel)
        .values({
          originalContactId: foreign.id,
          contactId: foreign.id,
          inboxId,
          channel: "whatsapp",
          source: "whatsapp",
          sourceId: `foreign-${foreign.id}`,
        })
        .returning({ id: schema.contactInboxModel.id })

      const filled = await fill(
        { contactInboxId: contactInbox.id, sourceId: `foreign-${foreign.id}` },
        {
          phoneNumber: "+84900000008",
          email: "k@l.co",
        },
      )

      expect(filled).toEqual({
        contactId: null,
        phoneNumber: false,
        email: false,
      })
      expect(await rowOf(foreign.id)).toEqual({
        phoneNumber: null,
        email: null,
      })
    })

    test("a contact inbox that does not exist writes nothing", async () => {
      expect(
        await fill(
          { contactInboxId: "9223372036854775000", sourceId: "none" },
          { email: "m@n.co" },
        ),
      ).toEqual({ contactId: null, phoneNumber: false, email: false })
    })
  },
)
