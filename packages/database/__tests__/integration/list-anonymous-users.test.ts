// @vitest-environment node

/**
 * Run with `pnpm --filter @chatbotx.io/database test:db` against a migrated
 * database. The fixture transaction always rolls back.
 */
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { userRepository } from "../../src/repositories/user"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

describe.skipIf(!databaseUrl)("userRepository.listAnonymous", () => {
  let client: Client

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterAll(async () => {
    await client.end()
  })

  const withRollback = async (run: (tx: DatabaseClient) => Promise<void>) => {
    const db = drizzle({ client, schema, relations }) as DatabaseClient
    try {
      await db.transaction(async (tx) => {
        await run(tx)
        throw new RollbackSignal()
      })
    } catch (error) {
      if (!(error instanceof RollbackSignal)) {
        throw error
      }
    }
  }

  const insertUser = async (
    tx: DatabaseClient,
    values: Partial<typeof schema.userModel.$inferInsert> = {},
  ) => {
    const [user] = await tx
      .insert(schema.userModel)
      .values({
        email: `anon-${Date.now()}-${Math.random()}@example.test`,
        isAnonymous: true,
        ...values,
      })
      .returning({ id: schema.userModel.id })
    return user.id
  }

  const listAll = async (tx: DatabaseClient, limit: number) => {
    const rows: Awaited<ReturnType<typeof userRepository.listAnonymous>> = []
    let afterUserId: string | null = null
    do {
      const page = await userRepository.listAnonymous(
        { afterUserId, limit },
        tx,
      )
      rows.push(...page)
      afterUserId = page.length === limit ? (page.at(-1)?.id ?? null) : null
    } while (afterUserId)
    return rows
  }

  test("returns only anonymous users not awaiting deletion, with their usage", async () => {
    await withRollback(async (tx) => {
      const empty = await insertUser(tx)
      const used = await insertUser(tx)
      const member = await insertUser(tx)
      const tenantOwner = await insertUser(tx)
      const normal = await insertUser(tx, { isAnonymous: false })
      const deleting = await insertUser(tx, { deletionRequestedAt: new Date() })

      const workspaces = await tx
        .insert(schema.workspaceModel)
        .values([
          { name: "a", ownerId: used },
          { name: "b", ownerId: used },
          { name: "c", ownerId: normal },
        ])
        .returning({ id: schema.workspaceModel.id })
      await tx.insert(schema.workspaceMemberModel).values(
        [used, member, normal].map((userId) => ({
          userId,
          workspaceId: workspaces[0].id,
          role: "owner" as const,
        })),
      )
      await tx.insert(schema.accountModel).values(
        ["google", "facebook", "credential"].map((providerId) => ({
          accountId: `${providerId}-${used}`,
          providerId,
          userId: used,
        })),
      )
      await tx.insert(schema.userQuotaModel).values({ userId: used })
      await tx.insert(schema.tenantModel).values({ ownerId: tenantOwner })

      const created = [empty, used, member, tenantOwner, normal, deleting]
      const rows = (await listAll(tx, 500)).filter((row) =>
        created.includes(row.id),
      )

      const unused = {
        tenantId: schema.ROOT_TENANT_ID,
        createdAt: expect.any(Date),
        ownedWorkspaces: 0,
        memberships: 0,
        linkedAccounts: 0,
        ownsTenant: false,
        hasQuota: false,
      }
      expect(rows).toEqual([
        { ...unused, id: empty },
        {
          ...unused,
          id: used,
          ownedWorkspaces: 2,
          memberships: 1,
          linkedAccounts: 3,
          hasQuota: true,
        },
        { ...unused, id: member, memberships: 1 },
        { ...unused, id: tenantOwner, ownsTenant: true },
      ])
    })
  })

  test("pages by id without skipping or repeating a user", async () => {
    await withRollback(async (tx) => {
      const created = [
        await insertUser(tx),
        await insertUser(tx),
        await insertUser(tx),
      ]

      const ids = (await listAll(tx, 2)).map((row) => row.id)

      expect(ids.filter((id) => created.includes(id))).toEqual(created)
    })
  })
})
