import { beforeEach, describe, expect, test, vi } from "vitest"

/**
 * Workspace teardown of an SMS inbox hands the SMS integration's `disconnect`
 * the service credentials plus the number's pool pair, never lets a failed
 * pool removal block the teardown, and afterwards drops the Messaging
 * Services the teardown left empty.
 */

const loggerMock = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))

const listWithIntegrationsByWorkspaceMock = vi.fn()
const disconnectInboxMock = vi.fn()
const findByInboxIdMock = vi.fn()
const connectionTransitionMock = vi.fn()
const deleteEmptyServicesMock = vi.fn()

const dbMock = vi.hoisted(() => ({
  delete: vi.fn(() => ({ where: vi.fn().mockResolvedValue(undefined) })),
  update: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn((...args: unknown[]) => ({ and: args })),
  db: dbMock,
  eq: vi.fn((column: unknown, value: unknown) => ({ eq: [column, value] })),
  inArray: vi.fn((column: unknown, values: unknown) => ({
    inArray: [column, values],
  })),
  liftDecompressionLimit: vi.fn(),
  sql: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  coexistSyncRunRepository: {
    cancelActiveContactScanRuns: vi.fn(),
    lockIntegration: vi.fn(),
  },
  contactSyncRunRepository: { cancelForInbox: vi.fn() },
  connectionRepository: { findByInboxId: findByInboxIdMock },
  LIVE_RUN_STATUSES: [],
  PULL_CLAIMABLE_STATUSES: [],
}))

vi.mock("../src/connection/state-service", () => ({
  connectionStateService: { transition: connectionTransitionMock },
}))

vi.mock("@chatbotx.io/sequence-scheduler/dispatch-cancel", () => ({
  cancelPendingDispatchesForWorkspace: vi.fn().mockResolvedValue([]),
  removeDispatchesFromSchedule: vi.fn(),
}))

vi.mock("../src/base.service", () => ({
  BaseService: class {},
}))

vi.mock("../src/workspace-lifecycle/campaign-cleanup", () => ({
  cancelInFlightBroadcastsForWorkspace: vi.fn(),
  completeActiveSequenceEnrollmentsForWorkspace: vi.fn(),
}))

vi.mock("../src/workspace-lifecycle/smart-delay-cleanup", () => ({
  cancelSmartDelaysForWorkspace: vi.fn(),
}))

vi.mock("../src/inbox/service", () => ({
  inboxService: {
    disconnect: disconnectInboxMock,
    listWithIntegrationsByWorkspace: listWithIntegrationsByWorkspaceMock,
  },
}))

vi.mock("../src/coexist/service", () => ({
  coexistService: {
    tearDownForIntegration: vi.fn(),
  },
}))

vi.mock("../src/integration-sms/service", () => ({
  integrationSmsService: { deleteEmptyServices: deleteEmptyServicesMock },
}))

vi.mock("../src/logger", () => ({
  logger: loggerMock,
}))

const serviceAuth = {
  authType: "custom",
  provider: "twilio",
  accountSid: "AC1",
  authTokenEncrypted: '{"ciphertext":"x"}',
}

const makeInbox = (id: string, providerNumberId: string) => ({
  id,
  channel: "sms",
  workspaceId: "workspace-1",
  integrationSms: {
    id: `integration-${id}`,
    providerNumberId,
    service: { auth: serviceAuth, messagingServiceSid: "MG1" },
  },
})

const makeTx = () => {
  const deleteWhereMock = vi.fn().mockResolvedValue(undefined)
  const deleteMock = vi.fn(() => ({ where: deleteWhereMock }))
  return { tx: { delete: deleteMock, update: vi.fn() }, deleteMock }
}

const teardown = async (
  sms: { disconnect: (auth: unknown) => Promise<void> },
  teardownLevel: "pause" | "disconnect" = "disconnect",
) => {
  const { tx, deleteMock } = makeTx()
  const { workspaceLifecycleService } = await import(
    "../src/workspace-lifecycle/service"
  )
  await workspaceLifecycleService.disconnectWorkspaceChannels({
    workspaceId: "workspace-1",
    ownerId: "owner-1",
    teardownLevel,
    integrations: { sms },
    tx: tx as never,
  })
  return { deleteMock, tx }
}

beforeEach(() => {
  vi.clearAllMocks()
  listWithIntegrationsByWorkspaceMock.mockResolvedValue([
    makeInbox("inbox-1", "PN1"),
    makeInbox("inbox-2", "PN2"),
  ])
  disconnectInboxMock.mockResolvedValue(undefined)
  findByInboxIdMock.mockResolvedValue(undefined)
  connectionTransitionMock.mockResolvedValue(undefined)
  deleteEmptyServicesMock.mockResolvedValue(undefined)
})

describe("workspace teardown of SMS inboxes", () => {
  test("workspace teardown removes each number from the pool and deletes empty services, never throwing", async () => {
    const disconnect = vi.fn(() => Promise.reject(new Error("twilio down")))

    const { deleteMock } = await teardown({ disconnect })

    for (const providerNumberId of ["PN1", "PN2"]) {
      expect(disconnect).toHaveBeenCalledWith({
        ...serviceAuth,
        smsNumber: { messagingServiceSid: "MG1", providerNumberId },
      })
    }
    const schema = await import("@chatbotx.io/database/schema")
    expect(deleteMock.mock.calls.map(([model]) => model)).toEqual([
      schema.integrationSmsModel,
      schema.integrationSmsModel,
    ])
    expect(disconnectInboxMock).toHaveBeenCalledTimes(2)
    // A caller-owned transaction is still open here: the Twilio delete must
    // not run inside it, so the caller deletes empty services after commit.
    expect(deleteEmptyServicesMock).not.toHaveBeenCalled()
  })

  test("without a caller transaction, empty services are deleted after every inbox was torn down, with no tx", async () => {
    const disconnect = vi.fn(async () => undefined)
    const { workspaceLifecycleService } = await import(
      "../src/workspace-lifecycle/service"
    )

    await workspaceLifecycleService.disconnectWorkspaceChannels({
      workspaceId: "workspace-1",
      ownerId: "owner-1",
      teardownLevel: "disconnect",
      integrations: { sms: { disconnect } },
    })

    expect(deleteEmptyServicesMock).toHaveBeenCalledTimes(1)
    expect(deleteEmptyServicesMock).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
    })
    const lastInboxDisconnect = Math.max(
      ...disconnectInboxMock.mock.invocationCallOrder,
    )
    expect(deleteEmptyServicesMock.mock.invocationCallOrder[0]).toBeGreaterThan(
      lastInboxDisconnect,
    )
    expect(dbMock.delete).toHaveBeenCalled()
  })

  test("a pause keeps the numbers in the pool and the services", async () => {
    const disconnect = vi.fn(async () => undefined)

    await teardown({ disconnect }, "pause")

    expect(disconnect).not.toHaveBeenCalled()
    expect(deleteEmptyServicesMock).not.toHaveBeenCalled()
    expect(disconnectInboxMock).toHaveBeenCalledTimes(2)
  })
})
