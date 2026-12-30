import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getForWorkspace: vi.fn(),
  assertChannelCreatable: vi.fn(async () => undefined),
  resolveOAuthCredential: vi.fn(async () => ({ credential: {} })),
}))

vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  connectionStateService: { getForWorkspace: mocks.getForWorkspace },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  connectionNotConfiguredException: (p: string) =>
    new Error(`not-configured:${p}`),
  connectionNotOAuthException: (p: string) => new Error(`not-oauth:${p}`),
  notFoundException: (m: string) => new Error(m),
}))
vi.mock("@chatbotx.io/connections", () => ({
  CONNECTION_REGISTRY: {
    instagram: { provider: { strategy: "oauth_redirect" } },
    messenger: { provider: { strategy: "oauth_redirect" } },
    leadConnector: { provider: { strategy: "oauth_redirect" } },
  },
}))
vi.mock("@/features/connections/lib/assert-generic-provider-allowed", () => ({
  assertGenericProviderAllowed: vi.fn(),
}))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  assertChannelCreatable: mocks.assertChannelCreatable,
}))
vi.mock("@/features/connections/lib/resolve-connect-credential", () => ({
  resolveOAuthCredential: mocks.resolveOAuthCredential,
}))

const { assertConnectLinkProvider } = await import(
  "@/features/connect-links/lib/assert-link-provider"
)

const base = {
  workspaceId: "ws-1",
  provider: "instagram" as const,
  ownerId: "owner-1",
  reconnectConnectionId: "conn-1",
}

describe("assertConnectLinkProvider reconnect target", () => {
  beforeEach(() => vi.clearAllMocks())

  test("rejects a connection that is not in this workspace", async () => {
    mocks.getForWorkspace.mockResolvedValue(undefined)
    await expect(assertConnectLinkProvider(base)).rejects.toThrow(
      "Connection not found",
    )
    expect(mocks.getForWorkspace).toHaveBeenCalledWith({
      id: "conn-1",
      workspaceId: "ws-1",
    })
  })

  test("rejects a connection of another provider", async () => {
    mocks.getForWorkspace.mockResolvedValue({ provider: "messenger" })
    await expect(assertConnectLinkProvider(base)).rejects.toThrow(
      "Connection not found",
    )
  })

  test("accepts a same-provider connection of this workspace", async () => {
    mocks.getForWorkspace.mockResolvedValue({ provider: "instagram" })
    await expect(assertConnectLinkProvider(base)).resolves.toBeUndefined()
  })
})

test("leadConnector is never offered through a login-free link", async () => {
  await expect(
    assertConnectLinkProvider({
      workspaceId: "ws-1",
      provider: "leadConnector",
      ownerId: "owner-1",
    }),
  ).rejects.toThrow("not-oauth:leadConnector")
})
