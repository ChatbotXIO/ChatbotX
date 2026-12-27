import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../src/client"
import { platformAiCredentialRepository } from "../src/repositories/platform-ai-credential/repository"
import { platformAiProviderModel } from "../src/schema"

const dialect = new PgDialect()
const buildTx = (rows: { provider: string }[]) => {
  const limit = vi.fn().mockResolvedValue(rows)
  const where = vi.fn().mockReturnValue({ limit })
  const from = vi.fn().mockReturnValue({ where })
  const select = vi.fn().mockReturnValue({ from })
  return {
    tx: { select } as unknown as DatabaseClient,
    select,
    from,
    where,
    limit,
  }
}

describe("AI Platform provider availability probe", () => {
  test.each([
    null,
    "owner-7",
  ])("reads only the configured active provider of owner %s", async (owner) => {
    const { tx, select, from, where, limit } = buildTx([{ provider: "openai" }])
    await expect(
      platformAiCredentialRepository.findActiveProviderByOwner(owner, tx),
    ).resolves.toBe("openai")
    expect(select).toHaveBeenCalledExactlyOnceWith({
      provider: platformAiProviderModel.provider,
    })
    expect(from).toHaveBeenCalledWith(platformAiProviderModel)
    const query = dialect.sqlToQuery(where.mock.calls[0][0])
    expect(query.sql).toContain('"isActive" = $')
    expect(query.sql).toContain('"secret" is not null')
    if (owner === null) {
      expect(query.sql).toContain('"userId" is null')
      expect(query.params).toEqual([true])
    } else {
      expect(query.sql).toContain('"userId" = $')
      expect(query.sql).not.toContain('"userId" is null')
      expect(query.params).toEqual([owner, true])
    }
    expect(limit).toHaveBeenCalledWith(1)
  })

  test("returns undefined when no configured active provider exists", async () => {
    const { tx } = buildTx([])
    await expect(
      platformAiCredentialRepository.findActiveProviderByOwner(null, tx),
    ).resolves.toBeUndefined()
  })
})

describe("provider deactivation", () => {
  const updateTx = (rows: { id: string }[]) => {
    const returning = vi.fn().mockResolvedValue(rows)
    const where = vi.fn().mockReturnValue({ returning })
    const set = vi.fn().mockReturnValue({ where })
    const update = vi.fn().mockReturnValue({ set })
    return {
      tx: { update } as unknown as DatabaseClient,
      set,
      where,
      returning,
    }
  }
  test.each([
    null,
    "owner-7",
  ])("updates only the selected active provider for owner %s", async (userId) => {
    const { tx, set, where, returning } = updateTx([{ id: "provider-1" }])
    await expect(
      platformAiCredentialRepository.deactivate(
        { userId, provider: "openai" },
        tx,
      ),
    ).resolves.toBe(true)
    expect(set).toHaveBeenCalledExactlyOnceWith({
      isActive: false,
      updatedAt: expect.any(Date),
    })
    const query = dialect.sqlToQuery(where.mock.calls[0][0])
    expect(query.sql).toContain('"provider" = $')
    expect(query.sql).toContain('"isActive" = $')
    expect(query.sql).toContain(
      userId === null ? '"userId" is null' : '"userId" = $',
    )
    expect(query.params).toEqual(
      userId === null ? ["openai", true] : [userId, "openai", true],
    )
    expect(returning).toHaveBeenCalledWith({ id: platformAiProviderModel.id })
  })
  test("a missing or already inactive provider is not updated", async () => {
    const { tx } = updateTx([])
    await expect(
      platformAiCredentialRepository.deactivate(
        { userId: "owner-7", provider: "openai" },
        tx,
      ),
    ).resolves.toBe(false)
  })
})
