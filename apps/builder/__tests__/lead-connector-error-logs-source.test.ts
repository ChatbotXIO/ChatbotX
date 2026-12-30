// @vitest-environment node

/** Where Error Logs take the LeadConnector name from, on the page and the API. */

import type { ReactElement } from "react"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listErrorLogs: vi.fn(),
  resolveName: vi.fn(),
  publicHandler: undefined as
    | ((args: {
        context: { workspace: { id: string } }
        input: Record<string, unknown>
      }) => Promise<unknown>)
    | undefined,
}))

// The page and the public route reach the database client on import.
vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/business/error-log", () => ({
  listErrorLogs: mocks.listErrorLogs,
}))
vi.mock("@/lib/workspace/resolve-lead-connector-name", () => ({
  resolveLeadConnectorName: mocks.resolveName,
}))
vi.mock("@/lib/auth/utils", () => ({
  assertCurrentUserCanAccessChatbot: vi.fn(),
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@/features/error-logs/error-logs-table", () => ({
  ErrorLogsTable: () => null,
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

const { default: ErrorLogsPage } = await import(
  "../src/app/space/[workspaceId]/error-logs/page"
)
await import("@/features/error-logs/api/public")

/** The element tree's first element that was given `prop`. */
const findProps = (node: unknown, prop: string): Record<string, unknown> => {
  const queue = [node]
  while (queue.length > 0) {
    const current = queue.shift()
    if (Array.isArray(current)) {
      queue.push(...current)
    } else if (current && typeof current === "object" && "props" in current) {
      const { props } = current as ReactElement<Record<string, unknown>>
      if (prop in props) {
        return props
      }
      queue.push(props.children)
    }
  }
  throw new Error(`no element with ${prop}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listErrorLogs.mockResolvedValue({ data: [], pageCount: 0 })
  mocks.resolveName.mockResolvedValue("Acme CRM")
})

describe("where the name comes from", () => {
  test("the page resolves it for its workspace, never from the address", async () => {
    const element = await ErrorLogsPage({
      params: Promise.resolve({ workspaceId: "1" }),
      searchParams: Promise.resolve({
        keyword: "acme",
        leadConnectorName: "Globex CRM",
      }),
    })

    expect(mocks.resolveName).toHaveBeenCalledWith("1")
    expect(mocks.listErrorLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        keyword: "acme",
        leadConnectorName: "Acme CRM",
      }),
    )
    expect(findProps(element, "promises")).toMatchObject({
      leadConnectorName: "Acme CRM",
    })
  })

  test("the public search resolves it for the token's workspace", async () => {
    await mocks.publicHandler?.({
      context: { workspace: { id: "1" } },
      input: { keyword: "acme" },
    })

    expect(mocks.resolveName).toHaveBeenCalledWith("1")
    expect(mocks.listErrorLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        leadConnectorName: "Acme CRM",
      }),
    )
  })

  test("the public list without a keyword needs no name", async () => {
    await mocks.publicHandler?.({
      context: { workspace: { id: "1" } },
      input: {},
    })

    expect(mocks.resolveName).not.toHaveBeenCalled()
  })
})
