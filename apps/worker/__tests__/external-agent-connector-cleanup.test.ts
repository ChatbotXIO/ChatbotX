import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getById: vi.fn(),
  cleanupStoreConnector: vi.fn(),
  withBlockedOwnerGuard: vi.fn(),
}))
const gateway = vi.hoisted(() => ({ name: "worker-gateway" }))

vi.mock("@chatbotx.io/business", () => ({
  externalAgentConnectorService: { getById: mocks.getById },
  metaBusinessAgentService: {
    cleanupStoreConnector: mocks.cleanupStoreConnector,
  },
  withBlockedOwnerGuard: mocks.withBlockedOwnerGuard,
}))
vi.mock("../src/lib/meta-business-agent-gateway", () => ({
  metaBusinessAgentGateway: gateway,
}))

const { cleanupExternalAgentConnector } = await import(
  "../src/default/handlers/external-agent-connector-cleanup"
)

const DATA = { connectorId: "connector-1", attemptRevision: 2 }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getById.mockResolvedValue({ id: "connector-1", workspaceId: "ws-1" })
  mocks.withBlockedOwnerGuard.mockImplementation(
    (_workspaceId: string, fn: () => Promise<unknown>) => fn(),
  )
  mocks.cleanupStoreConnector.mockResolvedValue(undefined)
})

describe("cleanupExternalAgentConnector", () => {
  test("runs the business cleanup with the job's data and the worker gateway, guarded by the row's workspace", async () => {
    await cleanupExternalAgentConnector(DATA)

    expect(mocks.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-1",
      expect.any(Function),
    )
    expect(mocks.cleanupStoreConnector).toHaveBeenCalledExactlyOnceWith({
      ...DATA,
      gateway,
    })
  })

  test("a row that is already gone is a no-op", async () => {
    mocks.getById.mockResolvedValue(null)

    await cleanupExternalAgentConnector(DATA)

    expect(mocks.withBlockedOwnerGuard).not.toHaveBeenCalled()
    expect(mocks.cleanupStoreConnector).not.toHaveBeenCalled()
  })

  test("a blocked owner is a bare return: nothing is cleaned and the job does not throw", async () => {
    mocks.withBlockedOwnerGuard.mockResolvedValue(undefined)

    await expect(cleanupExternalAgentConnector(DATA)).resolves.toBeUndefined()

    expect(mocks.cleanupStoreConnector).not.toHaveBeenCalled()
  })

  test("a failure rethrows so BullMQ retries", async () => {
    mocks.cleanupStoreConnector.mockRejectedValue(new Error("meta down"))

    await expect(cleanupExternalAgentConnector(DATA)).rejects.toThrow(
      "meta down",
    )
  })
})
