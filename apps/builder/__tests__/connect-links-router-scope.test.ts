// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: {
  context: Record<string, unknown>
  input: Record<string, unknown>
}) => Promise<unknown>

const { captured, makeApi } = vi.hoisted(() => {
  const captured: Record<string, Handler> = {}
  const makeApi = () => ({
    route: (config: { method: string; path: string }) => {
      const chain = {
        input: () => chain,
        output: () => chain,
        errors: () => chain,
        handler: (fn: Handler) => {
          captured[`${config.method} ${config.path}`] = fn
          return { handler: fn }
        },
      }
      return chain
    },
  })
  return { captured, makeApi }
})

const mocks = vi.hoisted(() => ({
  requireForWorkspace: vi.fn(),
  revoke: vi.fn(),
  listForWorkspace: vi.fn(),
}))

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope: () => makeApi() }))
vi.mock("@/lib/orpc/mcp-annotations", () => ({
  mcpSpec: (spec: unknown) => spec,
}))
vi.mock("@/lib/orpc/orpc-error-helper", () => ({
  possibleErrorsOnCreatingConnectLink: {},
  possibleErrorsOnFindingResource: {},
  possibleErrorsOnListingResource: {},
  possibleErrorsOnMutatingResource: {},
}))
vi.mock("@/features/connections/lib/connection-scope", () => ({
  assertTokenScopeForProvider: () => undefined,
}))
vi.mock("@chatbotx.io/business/connect-link", () => ({
  connectLinkService: {
    requireForWorkspace: mocks.requireForWorkspace,
    revoke: mocks.revoke,
    listForWorkspace: mocks.listForWorkspace,
  },
}))
vi.mock("../src/features/connect-links/lib/issue-connect-link", () => ({
  issueConnectLink: vi.fn(),
}))
vi.mock("../src/features/connect-links/lib/to-resource", () => ({
  toConnectLinkResource: (link: { id: string }) => ({ id: link.id }),
}))

await import("../src/features/connect-links/api/public")

const context = {
  workspace: { id: "ws-1" },
  apiToken: { id: "1", scopes: [] },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireForWorkspace.mockRejectedValue(new Error("notFound"))
})

describe("connect-links router is workspace scoped", () => {
  test("get with a foreign link id is a 404 and passes the caller's workspace", async () => {
    await expect(
      captured["GET /v1/connect-links/{id}"]({ context, input: { id: "x" } }),
    ).rejects.toThrow("notFound")
    expect(mocks.requireForWorkspace).toHaveBeenCalledWith({
      id: "x",
      workspaceId: "ws-1",
    })
  })

  test("revoke with a foreign link id is a 404 and never revokes", async () => {
    await expect(
      captured["DELETE /v1/connect-links/{id}"]({
        context,
        input: { id: "x" },
      }),
    ).rejects.toThrow("notFound")
    expect(mocks.revoke).not.toHaveBeenCalled()
  })

  test("list only asks for the caller's workspace", async () => {
    mocks.listForWorkspace.mockResolvedValue({ data: [], nextCursor: null })
    const route = Object.keys(captured).find(
      (key) => key === "GET /v1/connect-links",
    ) as string
    await captured[route]({ context, input: { limit: 10 } })
    expect(mocks.listForWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1" }),
    )
  })
})
