// @vitest-environment node

/**
 * The AI profile of a publish destination against a real database: one row per
 * destination, tenancy on every read and write, and the version-guarded writes
 * (a wrong version writes nothing; two simultaneous writers cannot both win).
 *
 * Runs only against an explicitly configured local database after the approved
 * migrations were applied: `pnpm --filter @chatbotx.io/database test:db`.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { PageProfileData } from "../../src/partials/publish-destination-profile"
import { relations } from "../../src/relations"
import { publishDestinationProfileRepository as repository } from "../../src/repositories/publish-destination-profile"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"
import { insertPublishDestination } from "./publish-destination-fixture"

const databaseUrl = realDatabaseUrl()
const FIELD = { value: "", sources: [], editedByUser: false }
const DATA: PageProfileData = {
  sells: FIELD,
  voice: FIELD,
  contact: FIELD,
  commonQuestions: { value: [], sources: [] },
  language: null,
}

describe.skipIf(!databaseUrl)("PublishDestinationProfile", () => {
  let client: Client
  // A second connection: queries on one `pg.Client` queue, so races need two.
  let secondClient: Client
  let userId: string
  let workspaceId: string
  let otherWorkspaceId: string
  let destinationId: string
  const database = (connection: Client = client) =>
    drizzle({ client: connection, relations, schema })
  const built = (expectedVersion: number, language: string | null = null) => ({
    workspaceId,
    publishDestinationId: destinationId,
    expectedVersion,
    data: { ...DATA, language },
    status: "ready" as const,
    factsStatus: "ok" as const,
    builtAt: new Date(),
  })

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    secondClient = new Client({ connectionString: databaseUrl as string })
    await secondClient.connect()
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await database()
      .insert(schema.userModel)
      .values({ email: `pdp-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const workspaces = await database()
      .insert(schema.workspaceModel)
      .values([
        { name: `pdp-${suffix}`, ownerId: user.id },
        { name: `pdp-other-${suffix}`, ownerId: user.id },
      ])
      .returning({ id: schema.workspaceModel.id })
    userId = user.id
    workspaceId = workspaces[0].id
    otherWorkspaceId = workspaces[1].id
    destinationId = await insertPublishDestination(database(), {
      label: "profile",
      workspaceId,
    })
  })

  afterAll(async () => {
    await client.query(`DELETE FROM "Workspace" WHERE "ownerId" = $1`, [userId])
    await client.query(`DELETE FROM "User" WHERE id = $1`, [userId])
    await client.end()
    await secondClient.end()
  })

  const rowsOf = async (id: string) =>
    (
      await client.query(
        `SELECT "version", "data", "instructions" FROM "PublishDestinationProfile" WHERE "publishDestinationId" = $1`,
        [id],
      )
    ).rows
  const rows = () => rowsOf(destinationId)

  test("one row per destination; every successful write adds 1 to the version", async () => {
    expect(await repository.upsert(built(0), database())).toBe(true)
    expect(await repository.upsert(built(1, "vi"), database())).toBe(true)
    expect(
      await repository.updateFields(
        {
          workspaceId,
          publishDestinationId: destinationId,
          expectedVersion: 2,
          patch: { sells: { ...FIELD, value: "shoes", editedByUser: true } },
          instructions: ["Be brief"],
        },
        database(),
      ),
    ).toBe(true)

    const found = await rows()
    expect(found).toHaveLength(1)
    expect(found[0].version).toBe(3)
    // The patch replaced `sells` only; the other keys are as the rebuild left them.
    expect(found[0].data.sells).toEqual({
      ...FIELD,
      value: "shoes",
      editedByUser: true,
    })
    expect(found[0].data.voice).toEqual(FIELD)
    expect(found[0].data.contact).toEqual(FIELD)
    expect(found[0].data.language).toBe("vi")
  })

  test("a rebuild keeps the owner's instructions", async () => {
    const [{ version }] = await rows()

    expect(await repository.upsert(built(version, "de"), database())).toBe(true)

    const [after] = await rows()
    expect(after.instructions).toEqual(["Be brief"])
    expect(after.data.language).toBe("de")
  })

  test("a wrong version, or creating twice, writes nothing", async () => {
    const before = await rows()

    expect(await repository.upsert(built(0, "xx"), database())).toBe(false)
    expect(await repository.upsert(built(7, "xx"), database())).toBe(false)
    expect(
      await repository.updateFields(
        {
          workspaceId,
          publishDestinationId: destinationId,
          expectedVersion: 1,
          patch: { language: "xx" },
        },
        database(),
      ),
    ).toBe(false)

    expect(await rows()).toEqual(before)
  })

  test.each([
    ["more than 20 lines", Array.from({ length: 21 }, () => "x")],
    ["a line over 120 characters", ["x".repeat(121)]],
  ])("rejects instructions with %s and writes nothing", async (_label, instructions) => {
    const before = await rows()

    await expect(
      repository.updateFields(
        {
          workspaceId,
          publishDestinationId: destinationId,
          expectedVersion: before[0].version,
          patch: {},
          instructions,
        },
        database(),
      ),
    ).rejects.toThrow("at most 20 instructions")

    expect(await rows()).toEqual(before)
  })

  test("two simultaneous writers at the same version: exactly one wins", async () => {
    const [{ version }] = await rows()

    const results = await Promise.all([
      repository.upsert(built(version, "a"), database()),
      repository.upsert(built(version, "b"), database(secondClient)),
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
    expect((await rows())[0].version).toBe(version + 1)
  })

  test("two simultaneous creators of a fresh destination: exactly one wins", async () => {
    const fresh = await insertPublishDestination(database(), {
      label: "race",
      workspaceId,
    })
    const create = (connection: Client) =>
      repository.upsert(
        { ...built(0), publishDestinationId: fresh },
        database(connection),
      )

    const results = await Promise.all([create(client), create(secondClient)])

    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await rowsOf(fresh)).toHaveLength(1)
  })

  test("a destination of another workspace is never given a profile", async () => {
    const foreign = await insertPublishDestination(database(), {
      label: "foreign",
      workspaceId: otherWorkspaceId,
    })

    expect(
      await repository.upsert(
        { ...built(0), publishDestinationId: foreign },
        database(),
      ),
    ).toBe(false)

    expect(await rowsOf(foreign)).toHaveLength(0)
  })

  test("another workspace reads and writes nothing", async () => {
    const other = {
      workspaceId: otherWorkspaceId,
      publishDestinationId: destinationId,
    }
    const [{ version }] = await rows()

    expect(await repository.findByDestination(other, database())).toBeNull()
    expect(
      await repository.updateFields(
        { ...other, expectedVersion: version, patch: { language: "zz" } },
        database(),
      ),
    ).toBe(false)
    expect(
      await repository.upsert(
        { ...built(version, "zz"), workspaceId: otherWorkspaceId },
        database(),
      ),
    ).toBe(false)
    expect((await rows())[0].version).toBe(version)
  })
})
