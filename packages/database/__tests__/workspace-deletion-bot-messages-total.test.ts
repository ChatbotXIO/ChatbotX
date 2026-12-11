import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// The deployment pool's lifetime bot-message total reads the deleted
// workspaces' materialised `botMessagesTotal`, written with the deletion
// record, instead of expanding every record's usage-snapshot JSONB.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  inserted: [] as unknown[],
  executed: [] as string[],
  /** `notExists` subqueries the lifetime sum filtered the deletion records by. */
  notExists: [] as unknown[],
  liveTotal: "0" as string | null,
  deletedTotal: "0" as string | null,
}))

vi.mock("../src/client", () => {
  const select = () => ({
    from: (table: { id?: string; count?: string }) => {
      if (table.id === "id") {
        // WorkspaceDeletionRecord: the filtered sum of deleted totals.
        return {
          where: () => Promise.resolve([{ total: mocks.deletedTotal }]),
        }
      }
      // A usage-row sum, or a `notExists` subquery (never awaited).
      const result = Promise.resolve([{ total: mocks.liveTotal }])
      return Object.assign(result, { where: () => ({ table }) })
    },
  })
  const insert = () => ({
    values: (values: unknown) => {
      mocks.inserted.push(values)
      const chain = {
        onConflictDoNothing: () => chain,
        returning: () => Promise.resolve([{ id: "1" }]),
      }
      return chain
    },
  })
  return {
    db: {
      select,
      insert,
      execute: (query: { text: string }) => {
        mocks.executed.push(query.text)
        return Promise.resolve({ rows: [{ total: mocks.deletedTotal }] })
      },
    },
    sql: (strings: TemplateStringsArray) => ({ text: strings.join("?") }),
    sum: () => "sum",
    eq: () => undefined,
    and: (...conditions: unknown[]) => conditions,
    notExists: (subquery: unknown) => {
      mocks.notExists.push(subquery)
      return subquery
    },
    count: () => undefined,
    desc: () => undefined,
    ilike: () => undefined,
    or: () => undefined,
  }
})
vi.mock("../src/schema", () => ({
  contactModel: {},
  inboxModel: {},
  userModel: {},
  workspaceBotMessageUsageModel: { count: "count" },
  workspaceDeletionRecordModel: { id: "id" },
  workspaceModel: { id: "workspace-id" },
  workspaceMacModel: {},
  workspaceMemberModel: {},
}))

const { workspaceBotMessageUsageRepository } = await import(
  "../src/repositories/workspace-bot-message-usage/repository"
)
const { workspaceDeletionRecordRepository } = await import(
  "../src/repositories/workspace-deletion-record/repository"
)

const period = (count: number) => ({
  count,
  periodStart: "2026-11-01T00:00:00.000Z",
  periodEnd: "2026-12-01T00:00:00.000Z",
})

beforeEach(() => {
  mocks.inserted = []
  mocks.executed = []
  mocks.notExists = []
})

describe("deletion record bot-message total", () => {
  test("is written with the record from the snapshot's periods", async () => {
    await workspaceDeletionRecordRepository.insertIfAbsent({
      deletionRequestedAt: null,
      deletionRequestedByEmail: null,
      deletionRequestedById: null,
      details: {} as never,
      ownerEmail: null,
      ownerId: "1",
      scheduledDeletionAt: null,
      tenantId: "1",
      usageSnapshot: {
        botMessages: [period(5), period(7)],
        channels: 0,
        contacts: 0,
        mac: [],
        ownerQuota: null,
        teamMembers: 0,
      },
      workspaceId: "111",
      workspaceName: "w",
    })
    expect(mocks.inserted[0]).toMatchObject({ botMessagesTotal: 12 })
  })

  test("is 0 for a workspace that never sent a bot message", async () => {
    await workspaceDeletionRecordRepository.insertIfAbsent({
      usageSnapshot: { botMessages: [] },
    } as never)
    expect(mocks.inserted[0]).toMatchObject({ botMessagesTotal: 0 })
  })
})

describe("workspaceBotMessageUsageRepository.sumLifetime", () => {
  test("adds live periods to the deleted workspaces' materialised totals", async () => {
    mocks.liveTotal = "30"
    mocks.deletedTotal = "12"
    expect(await workspaceBotMessageUsageRepository.sumLifetime()).toBe(42)
    // No raw SQL: the deleted part reads the materialised column only for
    // records whose workspace AND usage rows are both gone (the usage rows
    // outlive the workspace and are already in the live sum).
    expect(mocks.executed).toEqual([])
    expect(mocks.notExists).toEqual([
      { table: { id: "workspace-id" } },
      { table: { count: "count" } },
    ])
  })

  test("reads 0 when nothing was sent or deleted", async () => {
    mocks.liveTotal = null
    mocks.deletedTotal = null
    expect(await workspaceBotMessageUsageRepository.sumLifetime()).toBe(0)
  })
})
