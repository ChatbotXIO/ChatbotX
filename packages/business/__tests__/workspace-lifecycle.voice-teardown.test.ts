import { beforeEach, describe, expect, test, vi } from "vitest"

/**
 * Workspace teardown of a voice inbox hands the voice integration's
 * `disconnect` everything it needs to put the Twilio number back on its
 * previous config (the shared restore helper), and a failed restore never
 * blocks the teardown.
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

vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn((...args: unknown[]) => ({ and: args })),
  db: {},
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

vi.mock("../src/logger", () => ({
  logger: loggerMock,
}))

const previousVoiceConfig = {
  voiceUrl: "https://old.example/voice",
  voiceMethod: "POST",
  statusCallback: null,
  statusCallbackMethod: null,
  voiceApplicationSid: null,
}

const voiceAuth = {
  authType: "custom",
  provider: "twilio",
  accountSid: "AC1",
  authTokenEncrypted: '{"ciphertext":"x"}',
  webhookBaseUrl: "https://hooks.test",
}

const voiceInbox = {
  id: "inbox-voice",
  channel: "voice",
  workspaceId: "workspace-1",
  integrationVoice: {
    id: "integration-voice",
    provider: "twilio",
    auth: voiceAuth,
    providerNumberId: "PN1",
    previousVoiceConfig,
  },
}

const makeTx = () => {
  const deleteWhereMock = vi.fn().mockResolvedValue(undefined)
  const deleteMock = vi.fn(() => ({ where: deleteWhereMock }))
  return { tx: { delete: deleteMock, update: vi.fn() }, deleteMock }
}

const teardown = async (
  voice: { disconnect: (auth: unknown) => Promise<void> },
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
    integrations: { voice },
    tx: tx as never,
  })
  return { deleteMock }
}

beforeEach(() => {
  vi.clearAllMocks()
  listWithIntegrationsByWorkspaceMock.mockResolvedValue([voiceInbox])
  disconnectInboxMock.mockResolvedValue(undefined)
  findByInboxIdMock.mockResolvedValue(undefined)
  connectionTransitionMock.mockResolvedValue(undefined)
})

describe("workspace teardown of a voice inbox", () => {
  test("hands the voice disconnect the stored credentials, number and previous config", async () => {
    const disconnect = vi.fn(async () => undefined)

    await teardown({ disconnect })

    expect(disconnect).toHaveBeenCalledWith({
      ...voiceAuth,
      voiceNumber: {
        provider: "twilio",
        providerNumberId: "PN1",
        previousVoiceConfig,
      },
    })
  })

  test("a failed restore does not block the teardown", async () => {
    const disconnect = vi.fn(() => Promise.reject(new Error("twilio down")))

    const { deleteMock } = await teardown({ disconnect })

    expect(disconnect).toHaveBeenCalled()
    const schema = await import("@chatbotx.io/database/schema")
    expect(deleteMock.mock.calls.map(([model]) => model)).toContain(
      schema.integrationVoiceModel,
    )
    expect(disconnectInboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ inboxId: "inbox-voice" }),
    )
  })

  test("a pause (tenant suspend) keeps the number pointed at the inbox", async () => {
    const disconnect = vi.fn(async () => undefined)

    await teardown({ disconnect }, "pause")

    expect(disconnect).not.toHaveBeenCalled()
    expect(disconnectInboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ inboxId: "inbox-voice" }),
    )
  })
})
