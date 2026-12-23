import type { SQL } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test } from "vitest"
import type { DatabaseClient } from "../src/client"
import { workspaceMacRepository } from "../src/repositories/workspace-mac/repository"

const dialect = new PgDialect()
const periodStart = new Date("2026-09-01T00:00:00.000Z")

/**
 * Captures the WHERE of the `total` query; subqueries are built for real.
 */
function captureClient() {
  const real = drizzle.mock()
  const captured: { where?: ReturnType<PgDialect["sqlToQuery"]> } = {}
  const client = {
    select: (fields: Record<string, unknown>) =>
      "total" in fields
        ? {
            from: () => ({
              where: (condition: SQL) => {
                captured.where = dialect.sqlToQuery(condition)
                return Promise.resolve([{ total: "3" }])
              },
            }),
          }
        : real.select(fields as never),
  } as unknown as DatabaseClient
  return { client, captured }
}

const exactMonth = /"WorkspaceMac"\."periodStart" = \$(\d+)\)+$/

/** The month is matched exactly, never as a range. */
function expectExactMonth(where: ReturnType<PgDialect["sqlToQuery"]>) {
  const match = exactMonth.exec(where.sql)
  expect(match).not.toBeNull()
  expect(where.params[Number(match?.[1]) - 1]).toBe(periodStart.toISOString())
  expect(where.sql.match(/"periodStart"/g)).toHaveLength(1)
}

describe("workspaceMacRepository usage month sums", () => {
  test("sumForOwner filters on the exact periodStart", async () => {
    const { client, captured } = captureClient()

    await expect(
      workspaceMacRepository.sumForOwner({ ownerId: "7", periodStart }, client),
    ).resolves.toBe(3)

    expectExactMonth(captured.where as never)
  })

  test.each([
    ["a tenant", undefined],
    ["a pool owner", "7"],
  ])("sumForTenant of %s filters on the exact periodStart", async (_case, poolOwnerId) => {
    const { client, captured } = captureClient()

    await workspaceMacRepository.sumForTenant(
      { tenantId: "2", poolOwnerId, periodStart },
      client,
    )

    expectExactMonth(captured.where as never)
  })

  test("sumForPeriod skips pool rows, whose window is empty", async () => {
    const { client, captured } = captureClient()

    await workspaceMacRepository.sumForPeriod(periodStart, client)

    expect(captured.where).toMatchObject({
      sql: '(("WorkspaceMac"."periodStart" = $1) and ("WorkspaceMac"."periodEnd" > "WorkspaceMac"."periodStart"))',
      params: [periodStart.toISOString()],
    })
  })
})
