// @vitest-environment node

/**
 * The AI a workspace chose for each Posts AI task, against a real database:
 * one row per workspace, one statement per write, and two tasks written at the
 * same time both survive (the jsonb is merged, never replaced).
 *
 * Runs only against an explicitly configured local database after the approved
 * migrations were applied: `pnpm --filter @chatbotx.io/database test:db`.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import { socialPostAiSettingsRepository as repository } from "../../src/repositories/social-post-ai-settings"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("SocialPostAiSettings", () => {
  let client: Client
  // A second connection: queries on one `pg.Client` queue, so races need two.
  let secondClient: Client
  let userId: string
  let workspaceId: string
  let otherWorkspaceId: string
  const database = (connection: Client = client) =>
    drizzle({ client: connection, relations, schema })

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    secondClient = new Client({ connectionString: databaseUrl as string })
    await secondClient.connect()
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await database()
      .insert(schema.userModel)
      .values({ email: `psas-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const workspaces = await database()
      .insert(schema.workspaceModel)
      .values([
        { name: `psas-${suffix}`, ownerId: user.id },
        { name: `psas-other-${suffix}`, ownerId: user.id },
      ])
      .returning({ id: schema.workspaceModel.id })
    userId = user.id
    workspaceId = workspaces[0].id
    otherWorkspaceId = workspaces[1].id
  })

  afterAll(async () => {
    await client.query(`DELETE FROM "Workspace" WHERE "ownerId" = $1`, [userId])
    await client.query(`DELETE FROM "User" WHERE id = $1`, [userId])
    await client.end()
    await secondClient.end()
  })

  const rowCount = async (id: string) =>
    (
      await client.query(
        `SELECT count(*)::int AS n FROM "SocialPostAiSettings" WHERE "workspaceId" = $1`,
        [id],
      )
    ).rows[0].n as number

  test("a workspace that never chose has no choices and no row", async () => {
    expect(await repository.findChoices(workspaceId, database())).toEqual({})
    expect(await rowCount(workspaceId)).toBe(0)
  })

  test("saving a task creates the one row, and a second task is merged into it", async () => {
    await repository.saveChoice(
      {
        choice: { integrationId: "gemini", model: "m1" },
        task: "write",
        workspaceId,
      },
      database(),
    )
    await repository.saveChoice(
      {
        choice: { integrationId: "openai", model: "tts", voice: "nova" },
        task: "voice",
        workspaceId,
      },
      database(),
    )

    expect(await repository.findChoices(workspaceId, database())).toEqual({
      voice: { integrationId: "openai", model: "tts", voice: "nova" },
      write: { integrationId: "gemini", model: "m1" },
    })
    expect(await rowCount(workspaceId)).toBe(1)
    expect(await repository.findChoices(otherWorkspaceId, database())).toEqual(
      {},
    )
  })

  test("saving the same task again replaces only that task", async () => {
    await repository.saveChoice(
      {
        choice: { integrationId: "claude", model: "m2" },
        task: "write",
        workspaceId,
      },
      database(),
    )

    const choices = await repository.findChoices(workspaceId, database())

    expect(choices.write).toEqual({ integrationId: "claude", model: "m2" })
    expect(choices.voice?.voice).toBe("nova")
  })

  test("two tasks written at the same time, on two connections, both survive (also on a new workspace)", async () => {
    const results = await Promise.all([
      repository.saveChoice(
        {
          choice: { integrationId: "gemini", model: "img" },
          task: "image",
          workspaceId: otherWorkspaceId,
        },
        database(client),
      ),
      repository.saveChoice(
        {
          choice: { integrationId: "openai", model: "w" },
          task: "write",
          workspaceId: otherWorkspaceId,
        },
        database(secondClient),
      ),
    ])

    expect(results).toEqual([true, true])
    expect(await repository.findChoices(otherWorkspaceId, database())).toEqual({
      image: { integrationId: "gemini", model: "img" },
      write: { integrationId: "openai", model: "w" },
    })
    expect(await rowCount(otherWorkspaceId)).toBe(1)
  })

  test("onlyIfUnset never overwrites a saved task; two writers racing for an empty task leave one winner", async () => {
    const kept = await repository.saveChoice(
      {
        choice: { integrationId: "openai", model: "late" },
        onlyIfUnset: true,
        task: "write",
        workspaceId,
      },
      database(),
    )
    expect(kept).toBe(false)
    expect(
      (await repository.findChoices(workspaceId, database())).write,
    ).toEqual({ integrationId: "claude", model: "m2" })

    const race = await Promise.all(
      [client, secondClient].map((connection, index) =>
        repository.saveChoice(
          {
            choice: { integrationId: "openai", model: `tab-${index}` },
            onlyIfUnset: true,
            task: "image",
            workspaceId,
          },
          database(connection),
        ),
      ),
    )

    expect(race.filter(Boolean)).toHaveLength(1)
    expect(
      (await repository.findChoices(workspaceId, database())).image,
    ).toMatchObject({ integrationId: "openai" })
  })

  test("deleting the workspace removes its row", async () => {
    await client.query(`DELETE FROM "Workspace" WHERE id = $1`, [
      otherWorkspaceId,
    ])

    expect(await rowCount(otherWorkspaceId)).toBe(0)
  })
})
