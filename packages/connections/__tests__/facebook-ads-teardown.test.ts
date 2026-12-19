import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deleteForWorkspace: vi.fn(),
  releaseDeleted: vi.fn(),
}))

vi.mock("@chatbotx.io/business/integration-facebook-ads/service", () => ({
  integrationFacebookAdsService: { releaseDeleted: mocks.releaseDeleted },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationFacebookAdsRepository: {
    deleteForWorkspace: mocks.deleteForWorkspace,
  },
}))

const { facebookAdsConnectionTeardownHook } = await import(
  "../src/facebook-ads-teardown"
)

const tx = {} as never
const teardown = () =>
  facebookAdsConnectionTeardownHook({
    connection: { id: "conn-ads", workspaceId: "ws-1" } as never,
    auth: { authType: "none" } as never,
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe("facebookAdsConnectionTeardownHook", () => {
  test("deletes in the engine's transaction and releases that row only after the commit", async () => {
    const row = { id: "fb-1", workspaceId: "ws-1" }
    mocks.deleteForWorkspace.mockResolvedValue(row)

    const result = await teardown()
    expect(mocks.deleteForWorkspace).not.toHaveBeenCalled()

    await result.withinTransaction(tx)
    expect(mocks.deleteForWorkspace).toHaveBeenCalledWith("ws-1", tx)
    expect(mocks.releaseDeleted).not.toHaveBeenCalled()

    await result.afterCommit?.()
    expect(mocks.releaseDeleted).toHaveBeenCalledWith(row)
  })

  test("releases nothing when the row was already gone", async () => {
    mocks.deleteForWorkspace.mockResolvedValue(null)

    const result = await teardown()
    await result.withinTransaction(tx)
    await result.afterCommit?.()

    expect(mocks.releaseDeleted).not.toHaveBeenCalled()
  })
})
