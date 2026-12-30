// @vitest-environment node

/** What the flow editor is told about the LeadConnector integration. */

import { beforeEach, describe, expect, test, vi } from "vitest"
import type { z } from "zod"

const mocks = vi.hoisted(() => ({
  findByWorkspace: vi.fn(),
  resolveForOwner: vi.fn(),
  membership: vi.fn(),
  route: undefined as { method: string; path: string } | undefined,
  middlewares: [] as unknown[],
  output: undefined as unknown,
  handler: undefined as
    | ((args: { input: { workspaceId: string } }) => Promise<unknown>)
    | undefined,
}))

vi.mock("@/orpc", () => {
  const builder = {
    route: (route: { method: string; path: string }) => {
      mocks.route = route
      return builder
    },
    input: () => builder,
    use: (middleware: unknown) => {
      mocks.middlewares.push(middleware)
      return builder
    },
    output: (schema: unknown) => {
      mocks.output = schema
      return builder
    },
    handler: (handler: typeof mocks.handler) => {
      mocks.handler = handler
      return {}
    },
  }
  return { authorizedAPI: builder }
})
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: mocks.membership,
}))
// The status rule is the real one, the same the step's token is refused by.
vi.mock("@chatbotx.io/business", async () => ({
  isActiveConnectionStatus: (
    await vi.importActual<
      typeof import("../../../packages/business/src/connection/state")
    >("../../../packages/business/src/connection/state")
  ).isActiveConnectionStatus,
  connectionStateService: { list: vi.fn() },
  integrationLeadConnectorService: {
    findByWorkspace: mocks.findByWorkspace,
  },
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
  workspaceService: {
    findById: async ({ id }: { id: string }) => ({
      id,
      ownerId: "9",
      tenantId: "1",
    }),
  },
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: async () => "owner-1",
}))
vi.mock("@/lib/workspace/resolve-lead-connector-name", () => ({
  resolveLeadConnectorName: async () => "Acme CRM",
}))

await import("@/features/integration-lead-connector/api/private")

const row = (connectionStatus: string | null) => ({
  id: "77",
  connectionStatus,
  locationName: "Main account",
})
const keys = () =>
  mocks.resolveForOwner.mockResolvedValue({
    config: { clientId: "app-1", clientSecret: "secret-key" },
  })

const status = async () => {
  const result = await mocks.handler?.({ input: { workspaceId: "1" } })
  return (mocks.output as z.ZodType).parse(result)
}

beforeEach(() => {
  mocks.findByWorkspace.mockReset().mockResolvedValue(null)
  mocks.resolveForOwner.mockReset().mockResolvedValue(null)
})

describe("lead connector status procedure", () => {
  test("is a read behind workspace membership", () => {
    expect(mocks.route).toMatchObject({
      method: "GET",
      path: "/workspaces/{workspaceId}/lead-connector/status",
    })
    expect(mocks.middlewares).toEqual([mocks.membership])
  })

  test("is unavailable with no keys and no connection", async () => {
    expect(await status()).toEqual({
      name: "Acme CRM",
      available: false,
      connection: "none",
    })
  })

  test("is available with keys and no connection", async () => {
    keys()

    expect(await status()).toEqual({
      name: "Acme CRM",
      available: true,
      connection: "none",
    })
  })

  test.each([
    ["connected", "connected"],
    ["degraded", "connected"],
    ["needs_reauth", "needsReauth"],
    ["paused", "needsReauth"],
    [null, "needsReauth"],
  ])("maps a %s connection to %s, with or without keys", async (stored, shown) => {
    mocks.findByWorkspace.mockResolvedValue(row(stored))
    const expected = { name: "Acme CRM", available: true, connection: shown }

    expect(await status()).toEqual(expected)
    keys()
    expect(await status()).toEqual(expected)
  })

  test("returns nothing else", async () => {
    keys()
    mocks.findByWorkspace.mockResolvedValue(row("connected"))

    const result = await mocks.handler?.({ input: { workspaceId: "1" } })

    expect(Object.keys(result as object).sort()).toEqual([
      "available",
      "connection",
      "name",
    ])
  })
})
