import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/redis", () => ({ invalidateCacheByTags: vi.fn() }))

const {
  batchValidationError,
  exitCodeOf,
  MAX_BATCH_SIZE,
  runIdentityPhoneBackfill,
} = await import("../scripts/backfill-identity-phone")

type Row = Record<string, string | boolean | null>
const candidate = (
  contactId: string,
  channel: string,
  sourceId: string,
  sourceUserId: string | null = null,
): Row => ({
  contactInboxId: `ci-${contactId}`,
  contactId,
  workspaceId: "ws-1",
  channel,
  sourceId,
  sourceUserId,
  empty: true,
  cleared: false,
  blankPhone: false,
  captured: false,
})

/** A contact inbox of a contact that already has a phone (the page returns it, flagged). */
const withPhone = (contactId: string): Row => ({
  ...candidate(contactId, "whatsapp", `8491${contactId}`),
  empty: false,
})

const sqlText = (query: SQL) => new PgDialect().sqlToQuery(query).sql

/**
 * The inbox list comes through `execute`; each page scan and each write through
 * a transaction (`SET LOCAL` first), answered in turn / by `written`.
 */
const fakeDatabase = (batches: Row[][], written: (rows: number) => Row[]) => {
  const pages = [...batches]
  const execute = vi.fn(async (_query: SQL) => ({ rows: [{ id: "inbox-1" }] }))
  const statements: string[] = []
  const transaction = vi.fn(
    async (
      callback: (tx: {
        execute: (query: SQL) => Promise<{ rows: Row[] }>
      }) => Promise<unknown>,
    ) =>
      await callback({
        execute: vi.fn((query: SQL) => {
          const text = sqlText(query)
          statements.push(text)
          if (text.startsWith("SET LOCAL")) {
            return Promise.resolve({ rows: [] as Row[] })
          }
          return Promise.resolve({
            rows: text.includes("UPDATE") ? written(1) : (pages.shift() ?? []),
          })
        }),
      }),
  )
  return { execute, transaction, statements } as never
}

const options = { dryRun: false, batchSize: 10, pauseMs: 0 }

describe("batchValidationError", () => {
  test.each([0, -1, 1.5, MAX_BATCH_SIZE + 1])("rejects %s", (size) => {
    expect(batchValidationError(size)).toBeDefined()
  })

  test.each([1, 1000, MAX_BATCH_SIZE])("accepts %s", (size) => {
    expect(batchValidationError(size)).toBeUndefined()
  })
})

describe("runIdentityPhoneBackfill", () => {
  test("fills phone identities, skips a scoped id and a voice caller id, and clears the cache tags", async () => {
    const invalidate = vi.fn().mockResolvedValue(undefined)
    const database = fakeDatabase(
      [
        [
          candidate("1", "whatsapp", "84912345678"),
          candidate("2", "whatsapp", "US.1349", "US.1349"),
          candidate("3", "voice", "+14155550123"),
          candidate("4", "voice", "anonymous:call-1"),
          candidate("1", "whatsapp", "84987654321"),
        ],
      ],
      () => [{ id: "1", workspaceId: "ws-1" }],
    )

    const summary = await runIdentityPhoneBackfill(options, {
      database,
      invalidate,
    })

    expect(summary).toMatchObject({
      scanned: 5,
      filled: 1,
      skippedNotAPhone: 3,
      skippedDuplicateIdentity: 1,
      conflicts: 0,
    })
    expect(summary.sample).toEqual([{ contactId: "1", phone: "+84912345678" }])
    expect(invalidate).toHaveBeenCalledWith(["contacts:1", "contacts:ws-1"])
    expect(invalidate).toHaveBeenLastCalledWith(["contacts"])
  })

  test("counts and skips a cleared marker, a blank phone and a captured phone", async () => {
    const database = fakeDatabase(
      [
        [
          { ...candidate("1", "whatsapp", "84912345671"), cleared: true },
          { ...candidate("2", "whatsapp", "84912345672"), blankPhone: true },
          { ...candidate("3", "whatsapp", "84912345673"), captured: true },
          candidate("4", "whatsapp", "84912345674"),
        ],
      ],
      () => [{ id: "4", workspaceId: "ws-1" }],
    )

    const summary = await runIdentityPhoneBackfill(options, {
      database,
      invalidate: vi.fn(),
    })

    expect(summary).toMatchObject({
      scanned: 4,
      filled: 1,
      skippedCleared: 1,
      skippedBlankPhone: 1,
      skippedCaptured: 1,
      conflicts: 0,
    })
    expect(summary.sample).toEqual([{ contactId: "4", phone: "+84912345674" }])
  })

  test("a phone written between the select and the write is a conflict, and the exit code is 1", async () => {
    const database = fakeDatabase(
      [
        [
          candidate("1", "whatsapp", "84912345678"),
          candidate("2", "whatsapp", "84912345679"),
        ],
      ],
      () => [{ id: "1", workspaceId: "ws-1" }],
    )

    const summary = await runIdentityPhoneBackfill(options, {
      database,
      invalidate: vi.fn(),
    })

    expect(summary).toMatchObject({ filled: 1, conflicts: 1 })
    expect(exitCodeOf(summary)).toBe(1)
    expect(exitCodeOf({ ...summary, conflicts: 0 })).toBe(0)
  })

  test("a dry run reports what it would fill and neither writes nor touches the cache", async () => {
    const invalidate = vi.fn()
    const database = fakeDatabase(
      [
        [
          candidate("1", "whatsapp", "84912345678"),
          candidate("2", "voice", "+14155550123"),
        ],
      ],
      () => [],
    )

    const summary = await runIdentityPhoneBackfill(
      { ...options, dryRun: true },
      { database, invalidate },
    )

    expect(summary).toMatchObject({
      wouldFill: 1,
      filled: 0,
      skippedNotAPhone: 1,
    })
    const { statements } = database as unknown as { statements: string[] }
    expect(statements.some((text) => text.includes("UPDATE"))).toBe(false)
    expect(invalidate).not.toHaveBeenCalled()
  })

  test("a dry run dedupes within a page only and labels its count an upper bound", async () => {
    const samePage = candidate("1", "whatsapp", "84912345678")
    const database = fakeDatabase(
      [
        [samePage, { ...samePage, contactInboxId: "ci-1-same-page" }],
        [
          {
            ...candidate("1", "whatsapp", "84912345678"),
            contactInboxId: "ci-1-next-page",
          },
        ],
        [],
      ],
      () => [],
    )

    const summary = await runIdentityPhoneBackfill(
      { ...options, dryRun: true, batchSize: 2 },
      { database, invalidate: vi.fn() },
    )

    // Same page: counted once. Next page: counted again (memory stays bounded).
    expect(summary).toMatchObject({
      wouldFill: 2,
      wouldFillIsUpperBound: true,
      skippedDuplicateIdentity: 1,
    })
  })

  test("applying is not labelled an upper bound", async () => {
    const summary = await runIdentityPhoneBackfill(options, {
      database: fakeDatabase([[]], () => []),
      invalidate: vi.fn(),
    })
    expect(summary.wouldFillIsUpperBound).toBe(false)
  })

  test("pages an inbox until a batch is not full", async () => {
    const database = fakeDatabase(
      [
        [
          candidate("1", "whatsapp", "84912345671"),
          candidate("2", "whatsapp", "84912345672"),
        ],
        [candidate("3", "whatsapp", "84912345673")],
      ],
      () => [{ id: "x", workspaceId: "ws-1" }],
    )

    const summary = await runIdentityPhoneBackfill(
      { ...options, batchSize: 2 },
      { database, invalidate: vi.fn() },
    )

    expect(summary.scanned).toBe(3)
    const { statements } = database as unknown as { statements: string[] }
    expect(
      statements.filter((text) => text.includes("FROM (\n    SELECT id")),
    ).toHaveLength(2)
  })

  test("a full page with no qualifying row does not end the scan, the cursor moves past it", async () => {
    const database = fakeDatabase(
      [
        [withPhone("1"), withPhone("2")],
        [candidate("3", "whatsapp", "84912345673")],
      ],
      () => [{ id: "3", workspaceId: "ws-1" }],
    )

    const summary = await runIdentityPhoneBackfill(
      { ...options, batchSize: 2 },
      { database, invalidate: vi.fn() },
    )

    expect(summary).toMatchObject({ scanned: 1, filled: 1 })
    const calls = (
      database as unknown as { transaction: { mock: { calls: unknown[] } } }
    ).transaction.mock.calls
    // Page 1 (nothing qualifies), page 2, then the write.
    expect(calls).toHaveLength(3)
  })

  test("every page scan runs under a statement timeout", async () => {
    const database = fakeDatabase([[]], () => [])

    await runIdentityPhoneBackfill(options, { database, invalidate: vi.fn() })

    const { statements } = database as unknown as { statements: string[] }
    expect(statements[0]).toContain("SET LOCAL statement_timeout")
  })

  test("the write runs under both a lock timeout and a statement timeout, set before the UPDATE", async () => {
    const database = fakeDatabase(
      [[candidate("1", "whatsapp", "84912345678")]],
      () => [{ id: "1", workspaceId: "ws-1" }],
    )

    await runIdentityPhoneBackfill(options, { database, invalidate: vi.fn() })

    const { statements } = database as unknown as { statements: string[] }
    // Scan: statement timeout. Write: lock timeout, statement timeout, UPDATE.
    expect(statements.filter((text) => text.startsWith("SET LOCAL"))).toEqual([
      "SET LOCAL statement_timeout = '60s'",
      "SET LOCAL lock_timeout = '5000ms'",
      "SET LOCAL statement_timeout = '60s'",
    ])
    expect(statements.at(-1)).toContain("UPDATE")
  })
})
