import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
}))

vi.mock("@chatbotx.io/event-bus", () => ({
  emit: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  isNoRedisEnv: () => true,
}))

vi.mock("@chatbotx.io/utils", () => ({
  createId: () => "id-1",
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: { errorLogModel: { findMany: mocks.findMany } },
    $count: mocks.count,
  },
  relationsFilterToSQL: vi.fn(),
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  errorLogModel: { _: "ErrorLog" },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  deleteErrorLogsByIds: vi.fn(),
}))

const { listErrorLogs } = await import("../src/error-log/service")

/** The `where` the query handed to drizzle. */
const whereClause = () => mocks.findMany.mock.calls[0]?.[0]?.where

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findMany.mockResolvedValue([])
  mocks.count.mockResolvedValue(0)
})

describe("listErrorLogs", () => {
  // The Type column renders "Email" while `action` stores `smtp`, so an `ilike`
  // on the column alone finds nothing for the value the user is looking at.
  test("matches a provider by the label the table shows, not just the stored slug", async () => {
    await listErrorLogs({
      workspaceId: "ws-1",
      page: 1,
      perPage: 10,
      keyword: "Email",
    })

    expect(whereClause().OR).toContainEqual({ action: { in: ["smtp"] } })
  })

  test("keeps the free-text search over action and detail", async () => {
    await listErrorLogs({
      workspaceId: "ws-1",
      page: 1,
      perPage: 10,
      keyword: "timeout",
    })

    const or = whereClause().OR
    expect(or).toContainEqual({ action: { ilike: "%timeout%" } })
    expect(or).toContainEqual({ detail: { ilike: "%timeout%" } })
    // Nothing is labelled "timeout", so no provider term is added.
    expect(or).toHaveLength(2)
  })

  // `sourceId` is stored but neither rendered by this table nor returned by
  // the `analytics`-scoped public route, so an `ilike` over it would only be
  // an existence oracle for a channel identity the caller cannot read.
  test("never searches the channel-side contact id", async () => {
    await listErrorLogs({ workspaceId: "ws-1", keyword: "psid-1" })

    expect(whereClause().OR).toEqual([
      { action: { ilike: "%psid-1%" } },
      { detail: { ilike: "%psid-1%" } },
    ])
  })

  test("applies no search terms without a keyword", async () => {
    await listErrorLogs({ workspaceId: "ws-1", page: 1, perPage: 10 })

    expect(whereClause()).toEqual({ workspaceId: "ws-1" })
  })

  describe("in a workspace that renamed LeadConnector", () => {
    const search = (keyword: string) =>
      listErrorLogs({
        workspaceId: "ws-1",
        keyword,
        leadConnectorName: "Acme CRM",
      })

    test("finds its rows by the custom name", async () => {
      await search("acme")

      expect(whereClause().OR).toContainEqual({
        action: { in: ["leadconnector"] },
      })
    })

    // The table shows "Acme CRM", so neither the replaced name nor the stored
    // id is something the user can see.
    test("does not find them by the name it replaced", async () => {
      await search("LeadConnector")

      expect(whereClause().OR).toEqual([
        { action: { ilike: "%LeadConnector%", ne: "leadconnector" } },
        { detail: { ilike: "%LeadConnector%" } },
      ])
    })

    test("does not find them by another tenant's name", async () => {
      await search("Globex")

      expect(whereClause().OR).not.toContainEqual({
        action: { in: ["leadconnector"] },
      })
    })
  })

  test("searches the default name as before", async () => {
    await listErrorLogs({
      workspaceId: "ws-1",
      keyword: "LeadConnector",
      leadConnectorName: "LeadConnector",
    })

    expect(whereClause().OR).toEqual([
      { action: { ilike: "%LeadConnector%" } },
      { detail: { ilike: "%LeadConnector%" } },
      { action: { in: ["leadconnector"] } },
    ])
  })
})
