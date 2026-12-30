import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findHolders: vi.fn(),
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  uninstall: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findByProviderAndSourceIdsAnyWorkspace: mocks.findHolders,
  },
}))
vi.mock("@chatbotx.io/integration-leadconnector", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  uninstallLeadConnectorLocation: mocks.uninstall,
}))
vi.mock("../src/logger", () => ({ logger: mocks.logger }))

const { LeadConnectorApiError } = await import(
  "@chatbotx.io/integration-leadconnector"
)
const { leadConnectorTeardownHook, releaseFailedLeadConnectorConnect } =
  await import("../src/lead-connector-teardown")

const auth = { metadata: { locationId: "loc1" } } as never
const holder = (workspaceId: string, status: string) => ({
  workspaceId,
  status,
  sourceId: "loc1",
})
const teardown = () =>
  leadConnectorTeardownHook({
    connection: {
      id: "conn-1",
      workspaceId: "ws-1",
      provider: "leadConnector",
      sourceId: "loc1",
    } as never,
    auth,
  })
const release = () =>
  releaseFailedLeadConnectorConnect({ auth, sourceId: "loc1" })

beforeEach(() => {
  mocks.findHolders.mockResolvedValue([])
  mocks.uninstall.mockResolvedValue(undefined)
})

describe("leadConnectorTeardownHook", () => {
  test("removes the app when only this workspace is still on the account", async () => {
    mocks.findHolders.mockResolvedValue([
      holder("ws-1", "connected"),
      holder("ws-2", "disconnected"),
      holder("ws-3", "needs_reauth"),
    ])

    expect(await teardown()).toMatchObject({
      remoteErrors: [],
      skipGenericRemoteTeardown: true,
    })
    expect(mocks.uninstall).toHaveBeenCalledWith(auth)
    expect(mocks.findHolders).toHaveBeenCalledWith({
      provider: "leadConnector",
      sourceIds: ["loc1"],
    })
  })

  test.each([
    "connected",
    "degraded",
    "paused",
  ])("keeps the app while another workspace is %s on it", async (status) => {
    mocks.findHolders.mockResolvedValue([holder("ws-2", status)])

    expect(await teardown()).toMatchObject({
      remoteErrors: [],
      skipGenericRemoteTeardown: true,
    })
    expect(mocks.uninstall).not.toHaveBeenCalled()
  })

  test("a failed removal is reported and never throws", async () => {
    mocks.uninstall.mockRejectedValue(
      new LeadConnectorApiError(
        "LeadConnector returned 500 (unavailable)",
        500,
        "unavailable",
      ),
    )

    expect((await teardown()).remoteErrors).toEqual([
      "LeadConnector returned 500 (unavailable)",
    ])
  })

  test("a failed holder lookup removes nothing", async () => {
    mocks.findHolders.mockRejectedValue(new Error("database is down"))

    expect((await teardown()).remoteErrors).toEqual([
      "Provider-side teardown failed",
    ])
    expect(mocks.uninstall).not.toHaveBeenCalled()
  })
})

describe("releaseFailedLeadConnectorConnect", () => {
  test.each([
    "disconnected",
    "needs_reauth",
  ])("removes an install that only %s connections point to", async (status) => {
    mocks.findHolders.mockResolvedValue([
      holder("ws-1", status),
      holder("ws-2", status),
    ])
    await release()
    expect(mocks.uninstall).toHaveBeenCalledWith(auth)
  })

  test.each([
    ["ws-1", "connected"],
    ["ws-1", "degraded"],
    ["ws-1", "paused"],
    ["ws-2", "connected"],
    ["ws-2", "degraded"],
    ["ws-2", "paused"],
  ])("keeps the install while %s is %s on the account", async (workspaceId, status) => {
    mocks.findHolders.mockResolvedValue([holder(workspaceId, status)])
    await release()
    expect(mocks.uninstall).not.toHaveBeenCalled()
  })
})
