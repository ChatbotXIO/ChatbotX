import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../src/client"
import {
  CREATE_STEP_LEASE_MS,
  messagingAdOperationRepository,
} from "../src/repositories/messaging-ad-operation/repository"

describe("messagingAdOperationRepository.claimForRetry", () => {
  test("claims a failed row, or an unfinished one idle for the lease, and never a finished one", async () => {
    const returning = vi.fn(() => Promise.resolve([{ id: "op_1" }]))
    const where = vi.fn(() => ({ returning }))
    const set = vi.fn(() => ({ where }))
    const tx = { update: vi.fn(() => ({ set })) } as unknown as DatabaseClient

    const claimed = await messagingAdOperationRepository.claimForRetry(
      { id: "op_1", workspaceId: "ws_1" },
      tx,
    )

    expect(claimed).toEqual({ id: "op_1" })
    expect(set).toHaveBeenCalledWith({
      createState: "pending",
      lastError: null,
    })
    const query = new PgDialect().sqlToQuery(
      (where.mock.calls[0] as unknown[])[0] as never,
    )
    expect(query.sql).toContain('"createState" = $')
    expect(query.sql).toContain('"createState" <> $')
    expect(query.sql).toContain('"updatedAt" < CURRENT_TIMESTAMP - $')
    expect(query.params).toEqual(
      expect.arrayContaining(["failed", "adCreated", CREATE_STEP_LEASE_MS]),
    )
  })

  test("answers null when no row is claimable", async () => {
    const tx = {
      update: () => ({
        set: () => ({
          where: () => ({ returning: () => Promise.resolve([]) }),
        }),
      }),
    } as unknown as DatabaseClient

    expect(
      await messagingAdOperationRepository.claimForRetry(
        { id: "op_1", workspaceId: "ws_1" },
        tx,
      ),
    ).toBeNull()
  })
})
