// @vitest-environment node

/**
 * `Contact.phoneNumberClearedAt` against a real Postgres: the database-layer
 * automatic phone writers (`contactRepository.enrichIfNull` and
 * `mergeProfiles`) never fill a phone that was cleared on purpose, still merge
 * the other columns, and treat a blank incoming phone as absent. The service
 * writers are covered by
 * `packages/business/__tests__/integration/contact-phone-cleared-writers.test.ts`.
 * The fixture is committed and deleted again in `afterAll`.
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

describe.skipIf(!databaseUrl)("Contact.phoneNumberClearedAt readers", () => {
  let client: Client
  let db: ReturnType<typeof createDatabase>
  let workspaceId: string
  let ownerId: string
  const createDatabase = (c: Client) =>
    drizzle({ client: c, schema, relations })

  const newContact = async (
    values: Partial<typeof schema.contactModel.$inferInsert> = {},
  ): Promise<string> => {
    const [contact] = await db
      .insert(schema.contactModel)
      .values({ workspaceId, ...values })
      .returning({ id: schema.contactModel.id })
    return contact.id
  }

  const rowOf = async (id: string) =>
    await db.query.contactModel.findFirst({
      where: { id },
      columns: { phoneNumber: true, email: true, firstName: true },
    })

  /** A phone `ContactInfoCapture` row: proof the contact once had a phone. */
  const capturePhone = async (contactId: string) =>
    await db.execute(sql`
      INSERT INTO "ContactInfoCapture"
        ("workspaceId", "sourceType", "sourceId", "infoType", "contactId",
         "contactInboxId", "inboxId", "conversationId", "createdAt")
      VALUES (${workspaceId}::bigint, 'broadcast', ${contactId}::bigint, 'phone',
        ${contactId}::bigint, 1, 1, 1, now())
    `)

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    db = createDatabase(client)
    const [owner] = await db
      .insert(schema.userModel)
      .values({ email: `pcl-${Date.now()}-${Math.random()}@example.test` })
      .returning({ id: schema.userModel.id })
    ownerId = owner.id
    const [workspace] = await db
      .insert(schema.workspaceModel)
      .values({ name: "pcl", ownerId })
      .returning({ id: schema.workspaceModel.id })
    workspaceId = workspace.id
  })

  afterAll(async () => {
    await db.execute(
      sql`DELETE FROM "ContactInfoCapture" WHERE "workspaceId" = ${workspaceId}::bigint`,
    )
    await db
      .delete(schema.workspaceModel)
      .where(eq(schema.workspaceModel.id, workspaceId))
    await db.delete(schema.userModel).where(eq(schema.userModel.id, ownerId))
    await client.end()
  })

  describe("enrichIfNull", () => {
    test("fills a never-cleared empty phone and email", async () => {
      const id = await newContact()

      await contactRepository.enrichIfNull(
        { contactId: id, phoneNumber: "+84900000001", email: "a@b.co" },
        db,
      )

      expect(await rowOf(id)).toMatchObject({
        phoneNumber: "+84900000001",
        email: "a@b.co",
      })
    })

    test("keeps a cleared phone empty but still fills the email", async () => {
      const id = await newContact({ phoneNumberClearedAt: new Date() })

      await contactRepository.enrichIfNull(
        { contactId: id, phoneNumber: "+84900000002", email: "c@d.co" },
        db,
      )

      expect(await rowOf(id)).toMatchObject({
        phoneNumber: null,
        email: "c@d.co",
      })
    })

    test("a phone-only enrich of a cleared contact writes nothing", async () => {
      const id = await newContact({ phoneNumberClearedAt: new Date() })

      await contactRepository.enrichIfNull(
        { contactId: id, phoneNumber: "+84900000003" },
        db,
      )

      expect((await rowOf(id))?.phoneNumber).toBeNull()
    })
  })

  describe("mergeProfiles", () => {
    const merge = async (
      mode: "fill" | "overwrite",
      contactId: string,
      patch: { phoneNumber?: string; firstName?: string },
    ) =>
      await contactRepository.mergeProfiles(
        { workspaceId, mode, rows: [{ contactId, patch }] },
        db,
      )

    test.each([
      "fill",
      "overwrite",
    ] as const)("%s: a cleared empty phone stays empty while other columns merge", async (mode) => {
      const id = await newContact({ phoneNumberClearedAt: new Date() })

      const changed = await merge(mode, id, {
        phoneNumber: "+84900000004",
        firstName: "Ada",
      })

      expect(changed).toEqual([id])
      expect(await rowOf(id)).toMatchObject({
        phoneNumber: null,
        firstName: "Ada",
      })
    })

    test.each([
      "fill",
      "overwrite",
    ] as const)("%s: a never-cleared empty phone is filled", async (mode) => {
      const id = await newContact()

      await merge(mode, id, { phoneNumber: "+84900000005" })

      expect((await rowOf(id))?.phoneNumber).toBe("+84900000005")
    })

    test("a blank incoming phone is absent: it clears nothing in overwrite mode", async () => {
      const id = await newContact({ phoneNumber: "+84900000006" })

      const changed = await merge("overwrite", id, { phoneNumber: "  " })

      expect(changed).toEqual([])
      expect((await rowOf(id))?.phoneNumber).toBe("+84900000006")
    })
  })

  describe("an older clear (no marker): '' phone or a phone capture row", () => {
    test("fillEmptyPhone fills NULL, refuses '' and a captured contact", async () => {
      const never = await newContact()
      const blank = await newContact({ phoneNumber: "" })
      const captured = await newContact()
      await capturePhone(captured)

      for (const id of [never, blank, captured]) {
        await contactRepository.fillEmptyPhone(
          { workspaceId, id, phoneNumber: "+84900000020" },
          db,
        )
      }

      expect((await rowOf(never))?.phoneNumber).toBe("+84900000020")
      expect((await rowOf(blank))?.phoneNumber).toBe("")
      expect((await rowOf(captured))?.phoneNumber).toBeNull()
    })

    test("enrichIfNull and mergeProfiles follow the same rule", async () => {
      const blank = await newContact({ phoneNumber: "" })
      const captured = await newContact()
      await capturePhone(captured)

      for (const id of [blank, captured]) {
        await contactRepository.enrichIfNull(
          { contactId: id, phoneNumber: "+84900000021" },
          db,
        )
        await contactRepository.mergeProfiles(
          {
            workspaceId,
            mode: "fill",
            rows: [{ contactId: id, patch: { phoneNumber: "+84900000022" } }],
          },
          db,
        )
      }

      expect((await rowOf(blank))?.phoneNumber).toBe("")
      expect((await rowOf(captured))?.phoneNumber).toBeNull()
    })
  })
})
