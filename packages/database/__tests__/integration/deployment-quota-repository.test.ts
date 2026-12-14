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

  test("countResources counts active channels and distinct members only (T3)", async () => {
    class Rollback extends Error {}
    const suffix = createId()
    const seedUser = async (tx: DatabaseClient, label: string) => {
      const [user] = await tx
        .insert(schema.userModel)
        .values({ email: `deployment-quota-${label}-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      return user.id
    }
    const seedWorkspace = async (tx: DatabaseClient, ownerId: string) => {
      const [workspace] = await tx
        .insert(schema.workspaceModel)
        .values({ name: `deployment-quota-${createId()}`, ownerId })
        .returning({ id: schema.workspaceModel.id })
      return workspace.id
    }
    const seedChannel = async (
      tx: DatabaseClient,
      workspaceId: string,
      status: "connected" | "degraded" | "disconnected" | "paused",
    ) => {
      // Only a connected row has no reason; only a disconnected one a date.
      const lifecycle = {
        statusReason: status === "connected" ? null : ("manual" as const),
        disconnectedAt: status === "disconnected" ? new Date() : null,
      }
      const sourceId = `bot-${createId()}`
      const inboxId = createId()
      await tx.insert(schema.inboxModel).values({
        id: inboxId,
        workspaceId,
        name: sourceId,
        channel: "telegram",
        sourceId,
      })
      await tx.insert(schema.connectionModel).values({
        workspaceId,
        provider: "telegram",
        kind: "channel",
        channel: "telegram",
        inboxId,
        sourceId,
        displayName: sourceId,
        status,
        ...lifecycle,
      })
    }
    const seedIntegration = async (tx: DatabaseClient, workspaceId: string) => {
      const [integration] = await tx
        .insert(schema.integrationModel)
        .values({ workspaceId, integrationType: "googleSheets" })
        .returning({ id: schema.integrationModel.id })
      await tx.insert(schema.connectionModel).values({
        workspaceId,
        provider: "googleSheets",
        kind: "integration",
        sourceId: `sheet-${createId()}`,
        displayName: "Sheet",
        status: "connected",
        integrationId: integration.id,
      })
    }

    // A repeatable-read snapshot: rows other suites commit meanwhile never
    // move the counts between the two reads.
    await db
      .transaction(
        async (tx) => {
          const before = await deploymentQuotaRepository.countResources(tx)

          const owner = await seedUser(tx, "owner")
          const member = await seedUser(tx, "member")
          const first = await seedWorkspace(tx, owner)
          const second = await seedWorkspace(tx, owner)
          // The owner is a member of both workspaces: counted once.
          await tx.insert(schema.workspaceMemberModel).values([
            { workspaceId: first, userId: owner, role: "owner" },
            { workspaceId: second, userId: owner, role: "owner" },
            { workspaceId: second, userId: member, role: "agent" },
          ])
          await seedChannel(tx, first, "connected")
          await seedChannel(tx, second, "degraded")
          await seedChannel(tx, first, "disconnected")
          await seedChannel(tx, second, "paused")
          await seedIntegration(tx, first)

          const after = await deploymentQuotaRepository.countResources(tx)
          expect({
            workspaces: after.workspacesUsed - before.workspacesUsed,
            channels: after.channelsUsed - before.channelsUsed,
            teamMembers: after.teamMembersUsed - before.teamMembersUsed,
          }).toEqual({ workspaces: 2, channels: 2, teamMembers: 2 })
          throw new Rollback()
        },
        { isolationLevel: "repeatable read" },
      )
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) {
          throw error
        }
      })
  })

  test("ensureRow twice yields one row", async () => {
    await Promise.all([
      deploymentQuotaRepository.ensureRow(db),
      deploymentQuotaRepository.ensureRow(db),
    ])
    const rows = await db.select().from(schema.deploymentQuotaModel)
    expect(rows.map((row) => row.id)).toEqual([DEPLOYMENT_QUOTA_ID])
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
