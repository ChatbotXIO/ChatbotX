// @vitest-environment node

/**
 * The default signature against a real database: at most one per workspace
 * (the partial unique index), cleared by `clearDefault`, gone with its row,
 * and scoped to its workspace.
 *
 * Runs only against an explicitly configured local database after the approved
 * migrations were applied: `pnpm --filter @chatbotx.io/database test:db`.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import { socialPostSnippetRepository as repository } from "../../src/repositories/social-post-snippet"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("SocialPostSnippet default signature", () => {
  let client: Client
  let userId: string
  let workspaceId: string
  let otherWorkspaceId: string
  const database = () => drizzle({ client, relations, schema })
  const insert = async (name: string, workspace = workspaceId) => {
    const row = await repository.insert(
      {
        content: `— ${name}`,
        kind: "signature",
        name,
        position: 0,
        workspaceId: workspace,
      },
      database(),
    )
    if (!row) {
      throw new Error("insert failed")
    }
    return row
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await database()
      .insert(schema.userModel)
      .values({ email: `psds-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const workspaces = await database()
      .insert(schema.workspaceModel)
      .values([
        { name: `psds-${suffix}`, ownerId: user.id },
        { name: `psds-other-${suffix}`, ownerId: user.id },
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
  })

  test("a new snippet is not the default", async () => {
    const row = await insert("a")

    expect(row.isDefault).toBe(false)
    expect(await repository.findDefault(workspaceId, database())).toBeNull()
  })

  test("a second default in one workspace is refused by the index", async () => {
    const first = await insert("b")
    const second = await insert("c")
    await repository.update(
      { id: first.id, isDefault: true, workspaceId },
      database(),
    )

    await expect(
      repository.update(
        { id: second.id, isDefault: true, workspaceId },
        database(),
      ),
    ).rejects.toThrow()
    expect((await repository.findDefault(workspaceId, database()))?.id).toBe(
      first.id,
    )
  })

  test("clearing then setting moves the default; other workspaces keep theirs", async () => {
    const other = await insert("x", otherWorkspaceId)
    await repository.update(
      { id: other.id, isDefault: true, workspaceId: otherWorkspaceId },
      database(),
    )
    const next = await insert("d")

    await repository.clearDefault(workspaceId, database())
    await repository.update(
      { id: next.id, isDefault: true, workspaceId },
      database(),
    )

    expect((await repository.findDefault(workspaceId, database()))?.id).toBe(
      next.id,
    )
    expect(
      (await repository.findDefault(otherWorkspaceId, database()))?.id,
    ).toBe(other.id)
  })

  test("only a signature of the workspace can be marked as the default", async () => {
    const text = await insert("plain")
    await repository.update(
      { id: text.id, kind: "text", workspaceId },
      database(),
    )
    const current = await repository.findDefault(workspaceId, database())

    expect(
      await repository.setDefault({ id: text.id, workspaceId }, database()),
    ).toBe(false)
    expect(
      await repository.setDefault(
        { id: current?.id as string, workspaceId: otherWorkspaceId },
        database(),
      ),
    ).toBe(false)
    expect((await repository.findDefault(workspaceId, database()))?.id).toBe(
      current?.id,
    )
  })

  test("deleting the default signature leaves no default", async () => {
    const current = await repository.findDefault(workspaceId, database())

    await repository.delete(
      { id: current?.id as string, workspaceId },
      database(),
    )

    expect(await repository.findDefault(workspaceId, database())).toBeNull()
  })
})
