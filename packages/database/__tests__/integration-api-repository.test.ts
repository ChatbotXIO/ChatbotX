import type { SQL } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../src/client"
import { integrationApiRepository } from "../src/repositories/integration-api/repository"

describe("integrationApiRepository.rotateToken", () => {
  test("updates the token only while the channel's own inbox is connected", async () => {
    const returning = vi.fn().mockResolvedValue([])
    const where = vi.fn((_filter: SQL) => ({ returning }))
    const builder = drizzle.mock()
    const tx = {
      select: builder.select.bind(builder),
      update: () => ({ set: () => ({ where }) }),
    } as unknown as DatabaseClient

    const result = await integrationApiRepository.rotateToken(
      { id: "1", workspaceId: "10", tokenHash: "hash", tokenPrefix: "prefix" },
      tx,
    )

    expect(result).toBeNull()
    const query = new PgDialect().sqlToQuery(where.mock.calls[0][0])
    expect(query.sql).toContain(
      'exists (select "id" from "Inbox" where (("Inbox"."id" = "IntegrationApi"."inboxId") and ("Inbox"."status" = $3)))',
    )
    expect(query.params).toEqual(["1", "10", "connected"])
  })
})
