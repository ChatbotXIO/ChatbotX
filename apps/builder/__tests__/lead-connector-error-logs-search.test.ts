// @vitest-environment node

/**
 * What an Error Logs search finds in a workspace that renamed LeadConnector:
 * the public API's rows show the provider id, the builder's table the name.
 */

import { beforeEach, describe, expect, test, vi } from "vitest"

type Condition = { ilike?: string; ne?: string; in?: string[] }
type Where = {
  workspaceId: string
  OR?: Partial<Record<"action" | "detail", Condition>>[]
}

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  resolveName: vi.fn(),
  publicHandler: undefined as
    | ((args: {
        context: { workspace: { id: string } }
        input: { keyword: string }
      }) => Promise<{ data: { id: string }[] }>)
    | undefined,
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: { errorLogModel: { findMany: mocks.findMany } },
    $count: async () => 0,
  },
  relationsFilterToSQL: vi.fn(),
}))
vi.mock("@/lib/workspace/resolve-lead-connector-name", () => ({
  resolveLeadConnectorName: mocks.resolveName,
}))
vi.mock("@/orpc", () => {
  const builder = {
    route: () => builder,
    input: () => builder,
    output: () => builder,
    errors: () => builder,
    handler: (handler: typeof mocks.publicHandler) => {
      mocks.publicHandler = handler
      return {}
    },
  }
  return { workspaceTokenAuthAPIForScope: () => builder }
})

await import("@/features/error-logs/api/public")
const { listErrorLogs } = await import("@chatbotx.io/business/error-log")

const ROW = { id: "1", action: "leadconnector", detail: "Invalid JWT" }

const matches = (value: string, { ilike, ne, in: list }: Condition) =>
  (ilike === undefined ||
    value.toLowerCase().includes(ilike.replaceAll("%", "").toLowerCase())) &&
  (ne === undefined || value !== ne) &&
  (list === undefined || list.includes(value))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveName.mockResolvedValue("Acme CRM")
  mocks.findMany.mockImplementation(({ where }: { where: Where }) =>
    [ROW].filter((row) =>
      where.OR?.some((term) =>
        Object.entries(term).every(([column, condition]) =>
          matches(row[column as "action" | "detail"], condition),
        ),
      ),
    ),
  )
})

describe("public search", () => {
  const search = async (keyword: string) => {
    const result = await mocks.publicHandler?.({
      context: { workspace: { id: "1" } },
      input: { keyword },
    })
    return result?.data.map((row) => row.id)
  }

  test.each([
    "leadconnector",
    "LeadConnector",
    "Acme",
  ])("finds the row by %s", async (keyword) => {
    expect(await search(keyword)).toEqual(["1"])
  })

  test("does not find it by another tenant's name", async () => {
    expect(await search("Globex CRM")).toEqual([])
  })
})

describe("builder table search", () => {
  const search = async (keyword: string) => {
    const { data } = await listErrorLogs({
      workspaceId: "1",
      keyword,
      leadConnectorName: "Acme CRM",
    })
    return data.map((row) => row.id)
  }

  test("finds the row by the name it shows", async () => {
    expect(await search("Acme")).toEqual(["1"])
  })

  test.each([
    "leadconnector",
    "Globex CRM",
  ])("does not find it by %s", async (keyword) => {
    expect(await search(keyword)).toEqual([])
  })
})
