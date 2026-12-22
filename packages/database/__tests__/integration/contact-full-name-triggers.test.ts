// @vitest-environment node

/**
 * `Contact.displayName` and the plain `Contact.fullName` kept by the
 * "Contact_1_mark_display_name" / "Contact_2_compute_full_name" triggers
 * (migration `contact_full_name_display_name`), against a real Postgres:
 * every name rule, writers that never heard of `displayName` (an old app during
 * a rolling deploy, raw SQL), direct `fullName` writes, `ON CONFLICT`, the
 * profile merge SQL, concurrent edits, trigger order and replica mode.
 * Fixtures are committed and removed again in `afterAll`.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import { contactRepository } from "../../src/repositories/contact/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

type NameRow = {
  firstName: string | null
  lastName: string | null
  displayName: string | null
  fullName: string | null
}

describe.skipIf(!databaseUrl)("Contact full name triggers", () => {
  let client: Client
  let otherClient: Client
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

  const rowOf = async (id: string): Promise<NameRow> => {
    const row = await db.query.contactModel.findFirst({
      where: { id },
      columns: {
        firstName: true,
        lastName: true,
        displayName: true,
        fullName: true,
      },
    })
    if (!row) {
      throw new Error(`Contact ${id} not found`)
    }
    return row
  }

  const update = async (
    id: string,
    set: Partial<typeof schema.contactModel.$inferInsert>,
  ): Promise<NameRow> => {
    await db
      .update(schema.contactModel)
      .set(set)
      .where(eq(schema.contactModel.id, id))
    return await rowOf(id)
  }

  /** A contact the way the Messenger case stores it: Facebook's parts and name. */
  const facebookContact = async () =>
    await newContact({
      firstName: "Bence",
      lastName: "Nagy",
      displayName: "Nagy Laszlo Bence",
    })

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    otherClient = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    await otherClient.connect()
    db = createDatabase(client)
    const [owner] = await db
      .insert(schema.userModel)
      .values({ email: `cfn-${Date.now()}-${Math.random()}@example.test` })
      .returning({ id: schema.userModel.id })
    ownerId = owner.id
    const [workspace] = await db
      .insert(schema.workspaceModel)
      .values({ name: "cfn", ownerId })
      .returning({ id: schema.workspaceModel.id })
    workspaceId = workspace.id
  })

  afterAll(async () => {
    if (!client) {
      return
    }
    await db
      .delete(schema.workspaceModel)
      .where(eq(schema.workspaceModel.id, workspaceId))
    await db.delete(schema.userModel).where(eq(schema.userModel.id, ownerId))
    await client.end()
    await otherClient.end()
  })

  describe("insert", () => {
    test.each([
      [
        "first and last",
        { firstName: "John", lastName: "Smith" },
        "John Smith",
      ],
      ["first only", { firstName: "John" }, "John"],
      ["last only", { lastName: "Smith" }, "Smith"],
      ["no name", {}, null],
      [
        "a full name wins over the parts",
        {
          firstName: "Bence",
          lastName: "Nagy",
          displayName: "Nagy Laszlo Bence",
        },
        "Nagy Laszlo Bence",
      ],
      [
        "a full name alone",
        { displayName: "Nagy Laszlo Bence" },
        "Nagy Laszlo Bence",
      ],
      [
        "a blank full name falls back to the parts",
        { firstName: "John", lastName: "Smith", displayName: "   " },
        "John Smith",
      ],
    ])("%s", async (_label, values, fullName) => {
      const row = await rowOf(await newContact(values))

      expect(row.fullName).toBe(fullName)
    })

    test("a blank full name is stored as null, a padded one trimmed", async () => {
      expect(
        (await rowOf(await newContact({ displayName: "" }))).displayName,
      ).toBeNull()
      expect(
        (await rowOf(await newContact({ displayName: "  Nagy Laszlo  " })))
          .displayName,
      ).toBe("Nagy Laszlo")
    })

    test("a fullName sent on insert is replaced by the computed one", async () => {
      const row = await rowOf(
        await newContact({ firstName: "John", fullName: "junk" }),
      )

      expect(row.fullName).toBe("John")
    })
  })

  describe("update rules", () => {
    test("parts and the same full name sent together: all stored, full name shows", async () => {
      const id = await newContact({
        firstName: "Nagy",
        lastName: "Laszlo Bence",
      })

      const row = await update(id, {
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
      })

      expect(row).toEqual({
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("the same parts sent again keep the full name", async () => {
      const id = await facebookContact()

      const row = await update(id, { firstName: "Bence", lastName: "Nagy" })

      expect(row.displayName).toBe("Nagy Laszlo Bence")
      expect(row.fullName).toBe("Nagy Laszlo Bence")
    })

    test("a full name alone changes only the shown name", async () => {
      const id = await facebookContact()

      const row = await update(id, { displayName: "Nagy Trần Tuấn" })

      expect(row).toEqual({
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Trần Tuấn",
        fullName: "Nagy Trần Tuấn",
      })
    })

    test("the same full name sent again changes nothing", async () => {
      const id = await facebookContact()

      const row = await update(id, { displayName: "Nagy Laszlo Bence" })

      expect(row.fullName).toBe("Nagy Laszlo Bence")
    })

    test.each([
      ["first", { firstName: "Bob" }, "Bob Nagy"],
      ["last", { lastName: "Bob" }, "Bence Bob"],
      ["both", { firstName: "Bob", lastName: "Lee" }, "Bob Lee"],
      ["first cleared", { firstName: null }, "Nagy"],
    ])("a really changed %s name drops the full name, without sending one", async (_label, set, fullName) => {
      const id = await facebookContact()

      const row = await update(id, set)

      expect(row.displayName).toBeNull()
      expect(row.fullName).toBe(fullName)
    })

    test.each([
      ["null", null],
      ["an empty string", ""],
      ["blanks", "  "],
    ])("clearing the full name with %s goes back to first + last", async (_label, value) => {
      const id = await facebookContact()

      const row = await update(id, { displayName: value })

      expect(row.displayName).toBeNull()
      expect(row.fullName).toBe("Bence Nagy")
    })

    test("all names empty gives a null full name", async () => {
      const id = await facebookContact()

      const row = await update(id, {
        firstName: null,
        lastName: null,
        displayName: null,
      })

      expect(row.fullName).toBeNull()
    })

    test("an update of other columns leaves every name alone", async () => {
      const id = await facebookContact()

      await update(id, { city: "Hanoi" })

      expect(await rowOf(id)).toEqual({
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("a full name sent with a part change that happens in the same statement is kept", async () => {
      const id = await facebookContact()

      const row = await update(id, { firstName: "Bob", displayName: "Bob X" })

      expect(row.fullName).toBe("Bob X")
    })
  })

  describe("direct fullName writes are always replaced", () => {
    test("fullName alone", async () => {
      const id = await facebookContact()

      expect((await update(id, { fullName: "junk" })).fullName).toBe(
        "Nagy Laszlo Bence",
      )
    })

    test("fullName on a contact with no full name", async () => {
      const id = await newContact({ firstName: "John", lastName: "Smith" })

      expect((await update(id, { fullName: "junk" })).fullName).toBe(
        "John Smith",
      )
    })

    test("a part change together with a fullName still drops the stale full name", async () => {
      const id = await facebookContact()

      const row = await update(id, { firstName: "Bob", fullName: "anything" })

      expect(row.displayName).toBeNull()
      expect(row.fullName).toBe("Bob Nagy")
    })

    test("raw SQL does not get past it either", async () => {
      const id = await facebookContact()

      await client.query(
        `UPDATE "Contact" SET "fullName" = 'raw junk' WHERE id = $1`,
        [id],
      )

      expect((await rowOf(id)).fullName).toBe("Nagy Laszlo Bence")
    })
  })

  describe("writers that never heard of displayName", () => {
    test("a raw first-name update from an old app version drops the full name", async () => {
      const id = await facebookContact()

      await client.query(
        `UPDATE "Contact" SET "firstName" = 'Bob', "updatedAt" = now() WHERE id = $1`,
        [id],
      )

      expect(await rowOf(id)).toMatchObject({
        displayName: null,
        fullName: "Bob Nagy",
      })
    })

    test("an old app insert without displayName computes the full name", async () => {
      const result = await client.query<{ fullName: string }>(
        `INSERT INTO "Contact" ("id", "workspaceId", "firstName", "lastName")
         VALUES (generate_series(1, 1) + (SELECT COALESCE(max("id"), 0) FROM "Contact"), $1, 'Old', 'App')
         RETURNING "fullName"`,
        [workspaceId],
      )

      expect(result.rows[0]?.fullName).toBe("Old App")
      await client.query(
        `DELETE FROM "Contact" WHERE "workspaceId" = $1 AND "firstName" = 'Old'`,
        [workspaceId],
      )
    })

    test("ON CONFLICT DO UPDATE of a part drops the full name", async () => {
      const id = await facebookContact()

      const result = await client.query<NameRow>(
        `INSERT INTO "Contact" ("id", "workspaceId", "firstName")
         VALUES ($1, $2, 'Zed')
         ON CONFLICT ("id") DO UPDATE SET "firstName" = EXCLUDED."firstName"
         RETURNING "firstName", "lastName", "displayName", "fullName"`,
        [id, workspaceId],
      )

      expect(result.rows[0]).toEqual({
        firstName: "Zed",
        lastName: "Nagy",
        displayName: null,
        fullName: "Zed Nagy",
      })
    })

    test("ON CONFLICT DO UPDATE of the full name keeps it", async () => {
      const id = await facebookContact()

      const result = await client.query<NameRow>(
        `INSERT INTO "Contact" ("id", "workspaceId", "displayName")
         VALUES ($1, $2, 'Nagy Trần Tuấn')
         ON CONFLICT ("id") DO UPDATE SET "displayName" = EXCLUDED."displayName"
         RETURNING "firstName", "lastName", "displayName", "fullName"`,
        [id, workspaceId],
      )

      expect(result.rows[0]).toMatchObject({
        firstName: "Bence",
        displayName: "Nagy Trần Tuấn",
        fullName: "Nagy Trần Tuấn",
      })
    })
  })

  describe("mergeProfiles", () => {
    const merge = async (
      mode: "fill" | "overwrite",
      contactId: string,
      patch: {
        firstName?: string
        lastName?: string
        displayName?: string
        city?: string
      },
    ) =>
      await contactRepository.mergeProfiles(
        { workspaceId, mode, rows: [{ contactId, patch }] },
        db,
      )

    test("a merge that changes another column keeps the full name", async () => {
      const id = await facebookContact()

      const changed = await merge("overwrite", id, { city: "Hanoi" })

      expect(changed).toEqual([id])
      expect(await rowOf(id)).toMatchObject({
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("a merge of the same parts keeps the full name", async () => {
      const id = await facebookContact()

      const changed = await merge("overwrite", id, {
        firstName: "Bence",
        lastName: "Nagy",
        city: "Hanoi",
      })

      expect(changed).toEqual([id])
      expect((await rowOf(id)).fullName).toBe("Nagy Laszlo Bence")
    })

    test("a merge that really changes a part drops the full name", async () => {
      const id = await facebookContact()

      await merge("overwrite", id, { firstName: "Bob" })

      expect(await rowOf(id)).toMatchObject({
        displayName: null,
        fullName: "Bob Nagy",
      })
    })

    test("fill mode filling a first name keeps the full name of a displayName-only contact", async () => {
      const id = await newContact({ displayName: "Nagy Laszlo Bence" })

      const changed = await merge("fill", id, { firstName: "Bence" })

      expect(changed).toEqual([id])
      expect(await rowOf(id)).toEqual({
        firstName: "Bence",
        lastName: null,
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("fill mode never touches a filled name, so the full name stays", async () => {
      const id = await facebookContact()

      const changed = await merge("fill", id, { firstName: "Bob" })

      expect(changed).toEqual([])
      expect((await rowOf(id)).fullName).toBe("Nagy Laszlo Bence")
    })

    test("fill mode stores the imported full name on a contact with no name at all", async () => {
      const id = await newContact({})

      const changed = await merge("fill", id, {
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
      })

      expect(changed).toEqual([id])
      expect(await rowOf(id)).toEqual({
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("fill mode never replaces a name already shown with the imported full name", async () => {
      const named = await newContact({ firstName: "Bob" })
      const withFullName = await newContact({
        displayName: "Nagy Laszlo Bence",
      })

      expect(
        await merge("fill", named, { displayName: "Nagy Laszlo Bence" }),
      ).toEqual([])
      expect(
        await merge("fill", withFullName, { displayName: "Someone Else" }),
      ).toEqual([])

      expect((await rowOf(named)).fullName).toBe("Bob")
      expect((await rowOf(withFullName)).fullName).toBe("Nagy Laszlo Bence")
    })

    test("overwrite writes the imported full name together with its parts", async () => {
      const id = await newContact({
        firstName: "Nagy",
        lastName: "Laszlo Bence",
        displayName: "Nagy Laszlo Bence",
      })

      await merge("overwrite", id, {
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
      })

      expect(await rowOf(id)).toEqual({
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("overwrite with only a different full name changes the contact", async () => {
      const id = await facebookContact()

      const changed = await merge("overwrite", id, {
        displayName: "Nagy T. Bence",
      })

      expect(changed).toEqual([id])
      expect(await rowOf(id)).toMatchObject({
        firstName: "Bence",
        displayName: "Nagy T. Bence",
        fullName: "Nagy T. Bence",
      })
    })

    test("overwrite with no full name and the same full name stored changes nothing", async () => {
      const id = await facebookContact()

      expect(await merge("overwrite", id, { firstName: "Bence" })).toEqual([])
    })

    test("a contact without a full name computes it from the merged parts", async () => {
      const id = await newContact({ firstName: "John" })

      await merge("fill", id, { lastName: "Smith" })

      expect((await rowOf(id)).fullName).toBe("John Smith")
    })
  })

  describe("concurrency", () => {
    test("a part edit and a full name edit racing leave a consistent row", async () => {
      for (let attempt = 0; attempt < 10; attempt++) {
        const id = await facebookContact()

        await Promise.all([
          client.query(
            `UPDATE "Contact" SET "firstName" = 'Bob' WHERE id = $1`,
            [id],
          ),
          otherClient.query(
            `UPDATE "Contact" SET "displayName" = 'Race Name' WHERE id = $1`,
            [id],
          ),
        ])

        const row = await rowOf(id)
        const expected =
          row.displayName ??
          [row.firstName, row.lastName].filter(Boolean).join(" ")
        expect(row.fullName).toBe(expected)
        expect(row.firstName).toBe("Bob")
      }
    })
  })

  describe("triggers", () => {
    test("the mark trigger sorts before the compute trigger", async () => {
      const result = await client.query<{ tgname: string }>(
        `SELECT tgname FROM pg_trigger
         WHERE tgrelid = '"Contact"'::regclass AND NOT tgisinternal
         ORDER BY tgname`,
      )

      expect(result.rows.map((row) => row.tgname)).toEqual([
        "Contact_1_mark_display_name",
        "Contact_2_compute_full_name",
      ])
    })

    test("the generated expression is gone: fullName is a plain column", async () => {
      const result = await client.query<{ attgenerated: string }>(
        `SELECT attgenerated FROM pg_attribute
         WHERE attrelid = '"Contact"'::regclass AND attname = 'fullName'`,
      )

      expect(result.rows[0]?.attgenerated).toBe("")
    })

    test("replica mode (logical apply) fires no trigger: replicated values are stored as sent", async () => {
      const id = await facebookContact()

      await client.query("BEGIN")
      try {
        await client.query("SET LOCAL session_replication_role = replica")
        await client.query(
          `UPDATE "Contact"
           SET "firstName" = 'Rep', "lastName" = 'Lica', "displayName" = 'Replicated Name', "fullName" = 'Replicated Name'
           WHERE id = $1`,
          [id],
        )
        const inside = await client.query<NameRow>(
          `SELECT "firstName", "lastName", "displayName", "fullName" FROM "Contact" WHERE id = $1`,
          [id],
        )
        expect(inside.rows[0]).toEqual({
          firstName: "Rep",
          lastName: "Lica",
          displayName: "Replicated Name",
          fullName: "Replicated Name",
        })
        // a value no trigger would produce stays: proof the triggers did not run
        await client.query(
          `UPDATE "Contact" SET "fullName" = 'as sent' WHERE id = $1`,
          [id],
        )
        const stored = await client.query<{ fullName: string }>(
          `SELECT "fullName" FROM "Contact" WHERE id = $1`,
          [id],
        )
        expect(stored.rows[0]?.fullName).toBe("as sent")
      } finally {
        await client.query("ROLLBACK")
      }
    })
  })

  describe("what the migration kept", () => {
    test("the exact-name lookup index still serves the plain column", async () => {
      await client.query("BEGIN")
      try {
        await client.query("SET LOCAL enable_seqscan = off")
        const plan = await client.query(
          `EXPLAIN (COSTS OFF) SELECT "id" FROM "Contact"
           WHERE "workspaceId" = $1
             AND md5(btrim(regexp_replace("fullName", '[ \\t\\n\\v\\f\\r]+', ' ', 'g'))) = md5($2)`,
          [workspaceId, "Index Probe"],
        )

        expect(
          plan.rows.map((row) => String(Object.values(row)[0])).join("\n"),
        ).toContain("idx_contact_workspace_full_name_md5")
      } finally {
        await client.query("ROLLBACK")
      }
    })
  })
})
