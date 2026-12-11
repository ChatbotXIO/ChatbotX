// @vitest-environment node

/**
 * `deploymentQuotaRepository` against real Postgres: the singleton row and the
 * monotonic per-license monthly usage record. Skipped without a reachable
 * database or before the `DeploymentQuota` migration is applied.
 */

import { createId, DEPLOYMENT_QUOTA_ID } from "@chatbotx.io/utils"
import { drizzle } from "drizzle-orm/node-postgres"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { type DatabaseClient, inArray } from "../../src/client"
import { relations } from "../../src/relations"
import { deploymentQuotaRepository } from "../../src/repositories/deployment-quota"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

async function migrationApplied(): Promise<boolean> {
  if (!databaseUrl) {
    return false
  }
  const pool = new Pool({ connectionString: databaseUrl, max: 1 })
  try {
    const result = await pool.query<{ present: string | null }>(
      `select to_regclass('"DeploymentUsagePeriod"')::text as present`,
    )
    return result.rows[0].present !== null
  } catch {
    return false
  } finally {
    await pool.end().catch(() => undefined)
  }
}

const ready = await migrationApplied()

const PERIOD_START = new Date(Date.UTC(2026, 10, 1))
const PERIOD_END = new Date(Date.UTC(2026, 11, 1))

const figures = (value: number) => ({
  workspacesPeak: value,
  channelsPeak: value,
  teamMembersPeak: value,
  macUsed: value,
  monthlyBotMessagesUsed: value,
  botMessagesUsed: value,
})

describe.skipIf(!ready)("deploymentQuotaRepository", () => {
  let pool: Pool
  let db: DatabaseClient
  const licenseIds: string[] = []

  const newLicenseId = () => {
    const id = `test-license-${createId()}`
    licenseIds.push(id)
    return id
  }

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl as string, max: 4 })
    db = drizzle({ client: pool, schema, relations })
  })

  afterAll(async () => {
    await db
      .delete(schema.deploymentUsagePeriodModel)
      .where(inArray(schema.deploymentUsagePeriodModel.licenseId, licenseIds))
    await pool.end()
  })

  test("getOrCreate twice yields one row", async () => {
    const [first, second] = await Promise.all([
      deploymentQuotaRepository.getOrCreate(db),
      deploymentQuotaRepository.getOrCreate(db),
    ])
    expect(first.id).toBe(DEPLOYMENT_QUOTA_ID)
    expect(second.id).toBe(first.id)
    const rows = await db.select().from(schema.deploymentQuotaModel)
    expect(rows).toHaveLength(1)
  })

  test("a lower later value keeps the higher one", async () => {
    const licenseId = newLicenseId()
    const record = (value: number) =>
      deploymentQuotaRepository.recordPeriod(
        {
          licenseId,
          periodStart: PERIOD_START,
          periodEnd: PERIOD_END,
          figures: figures(value),
        },
        db,
      )
    await record(10)
    await record(4)
    await record(12)
    await record(7)

    const [row] = await deploymentQuotaRepository.listPeriods(
      licenseId,
      PERIOD_START,
      db,
    )
    expect(row).toMatchObject(figures(12))
  })

  test("another licenseId writes a second row", async () => {
    const a = newLicenseId()
    const b = newLicenseId()
    for (const licenseId of [a, b]) {
      await deploymentQuotaRepository.recordPeriod(
        {
          licenseId,
          periodStart: PERIOD_START,
          periodEnd: PERIOD_END,
          figures: figures(licenseId === a ? 1 : 2),
        },
        db,
      )
    }
    const [rowA] = await deploymentQuotaRepository.listPeriods(
      a,
      PERIOD_START,
      db,
    )
    const [rowB] = await deploymentQuotaRepository.listPeriods(
      b,
      PERIOD_START,
      db,
    )
    expect(rowA?.macUsed).toBe(1)
    expect(rowB?.macUsed).toBe(2)
  })

  test("listPeriods returns months since the given start, oldest first", async () => {
    const licenseId = newLicenseId()
    const months = [8, 9, 10].map((month) => new Date(Date.UTC(2026, month, 1)))
    for (const periodStart of months.toReversed()) {
      await deploymentQuotaRepository.recordPeriod(
        {
          licenseId,
          periodStart,
          periodEnd: new Date(
            Date.UTC(
              periodStart.getUTCFullYear(),
              periodStart.getUTCMonth() + 1,
              1,
            ),
          ),
          figures: figures(1),
        },
        db,
      )
    }
    const rows = await deploymentQuotaRepository.listPeriods(
      licenseId,
      months[1] as Date,
      db,
    )
    expect(rows.map((row) => row.periodStart.toISOString())).toEqual(
      months.slice(1).map((month) => month.toISOString()),
    )
  })
})
