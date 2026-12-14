// @vitest-environment node

/**
 * `workspaceBotMessageUsageRepository.sumLifetime` against real Postgres: a
 * deleted workspace whose usage rows survived is counted once, not once from
 * its rows and again from its deletion record. Runs in a rolled-back
 * transaction; skipped without a reachable database.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { workspaceBotMessageUsageRepository } from "../../src/repositories/workspace-bot-message-usage"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class Rollback extends Error {}

const PERIOD_START = new Date(Date.UTC(2026, 10, 1))
const PERIOD_END = new Date(Date.UTC(2026, 11, 1))

describe.skipIf(!databaseUrl)("workspaceBotMessageUsageRepository", () => {
  let pool: Pool
  let db: DatabaseClient

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl as string, max: 2 })
    db = drizzle({ client: pool, schema, relations })
  })

  afterAll(async () => {
    await pool.end()
  })

  test("sumLifetime counts a deleted workspace once", async () => {
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`
    // Ids of workspaces that no longer exist (no Workspace row).
    const withRows = `9${suffix}1`
    const withoutRows = `9${suffix}2`

    await db
      .transaction(async (tx) => {
        const [owner] = await tx
          .insert(schema.userModel)
          .values({ email: `bot-message-usage-${suffix}@example.test` })
          .returning({ id: schema.userModel.id })
        if (!owner) {
          throw new Error("user insert returned no row")
        }
        const before = await workspaceBotMessageUsageRepository.sumLifetime(tx)

        // Usage rows outlive their workspace AND a deletion record holds the
        // same total: counted once.
        await workspaceBotMessageUsageRepository.increment(
          {
            count: 5,
            ownerId: owner.id,
            periodStart: PERIOD_START,
            periodEnd: PERIOD_END,
            tenantId: schema.ROOT_TENANT_ID,
            workspaceId: withRows,
          },
          tx,
        )
        // Only a deletion record remains (its rows went with the owner).
        const record = (workspaceId: string, botMessagesTotal: number) => ({
          workspaceId,
          workspaceName: `deleted-${workspaceId}`,
          ownerId: owner.id,
          tenantId: schema.ROOT_TENANT_ID,
          usageSnapshot: {} as never,
          details: {} as never,
          botMessagesTotal,
        })
        await tx
          .insert(schema.workspaceDeletionRecordModel)
          .values([record(withRows, 5), record(withoutRows, 7)])

        const after = await workspaceBotMessageUsageRepository.sumLifetime(tx)
        expect(after - before).toBe(12)
        throw new Rollback()
      })
      .catch((err: unknown) => {
        if (!(err instanceof Rollback)) {
          throw err
        }
      })
  })
})
