// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  enable: vi.fn(),
  disable: vi.fn(),
  findIntegrationForCoexist: vi.fn(),
  findLatestRun: vi.fn(),
  record: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  coexistService: {
    enable: mocks.enable,
    disable: mocks.disable,
    findIntegrationForCoexist: mocks.findIntegrationForCoexist,
    findLatestRun: mocks.findLatestRun,
  },
  integrationTiktokPersonalService: {},
  tiktokPersonalQrSessionStore: {},
  workspaceService: {},
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: mocks.record },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueTiktokPersonalQrLogin: vi.fn(),
}))
vi.mock("@/features/channel-connect/lib/resolve-connect-owner", () => ({
  resolveConnectOwnerId: vi.fn(),
}))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  assertChannelCreatable: vi.fn(),
}))
vi.mock("@/integration", () => ({ integrations: {} }))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: vi.fn(),
}))
vi.mock("@chatbotx.io/integration-tiktok-personal", () => ({}))
vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { getTiktokPersonalHistorySync, setTiktokPersonalHistorySync } =
  await import(
    "@/features/integration-tiktok-personal/lib/manage-tiktok-personal"
  )

const ref = { workspaceId: "ws-1", id: "int-1" }

const run = (overrides: Record<string, unknown> = {}) => ({
  id: "run-1",
  status: "running",
  currentStep: "listing_conversations",
  startedAt: new Date(0),
  finishedAt: null,
  totalScan: 12,
  currentScan: 3,
  importedContactCount: 3,
  importedMessageCount: 40,
  skippedCount: 1,
  failedCount: 0,
  currentError: null,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findIntegrationForCoexist.mockResolvedValue({
    channel: "tiktokPersonal",
    coexistEnabled: true,
    coexistAiReadsSyncedHistory: true,
  })
  mocks.findLatestRun.mockResolvedValue(null)
})

describe("getTiktokPersonalHistorySync", () => {
  test.each([
    ["init", null, "waiting_listener"],
    ["running", "listing_conversations", "listing"],
    ["running", "receiving_messages", "syncing"],
    ["succeeded", "receiving_messages", "done"],
  ])("reads a %s run at step %s as phase %s", async (status, currentStep, phase) => {
    mocks.findLatestRun.mockResolvedValue(run({ status, currentStep }))

    const result = await getTiktokPersonalHistorySync(ref)

    expect(result.run).toMatchObject({
      phase,
      chatsTotal: 12,
      chatsDone: 3,
      importedMessageCount: 40,
    })
    expect(mocks.findIntegrationForCoexist).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationId: "int-1",
      channel: "tiktokPersonal",
    })
  })

  test("answers 404 for an account of another channel or none", async () => {
    mocks.findIntegrationForCoexist.mockResolvedValue(null)

    await expect(getTiktokPersonalHistorySync(ref)).rejects.toMatchObject({
      httpStatusCode: 404,
    })
  })
})

describe("setTiktokPersonalHistorySync", () => {
  test("keeps the stored AI choice when the caller leaves it out", async () => {
    mocks.enable.mockResolvedValue({ success: true, runId: "run-1" })

    const result = await setTiktokPersonalHistorySync({ ...ref, enabled: true })

    expect(mocks.enable).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationId: "int-1",
      channel: "tiktokPersonal",
      triggerSource: "manual",
      aiReadsSyncedHistory: undefined,
    })
    expect(mocks.record).toHaveBeenCalled()
    expect(result.enabled).toBe(true)
  })

  test("passes an explicit AI choice through", async () => {
    mocks.enable.mockResolvedValue({ success: true, runId: "run-1" })

    await setTiktokPersonalHistorySync({
      ...ref,
      enabled: true,
      aiReadsSyncedHistory: false,
    })

    expect(mocks.enable).toHaveBeenCalledWith(
      expect.objectContaining({ aiReadsSyncedHistory: false }),
    )
  })

  test("stops a running sync", async () => {
    mocks.disable.mockResolvedValue({ success: true })

    await setTiktokPersonalHistorySync({ ...ref, enabled: false })

    expect(mocks.disable).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationId: "int-1",
      channel: "tiktokPersonal",
    })
    expect(mocks.enable).not.toHaveBeenCalled()
  })

  test("answers 409, not 404, while a contact import holds the inbox", async () => {
    mocks.enable.mockResolvedValue({
      success: false,
      reason: "contact_import_running",
    })

    await expect(
      setTiktokPersonalHistorySync({ ...ref, enabled: true }),
    ).rejects.toMatchObject({
      code: "coexistContactImportRunning",
      httpStatusCode: 409,
    })
  })

  test("answers 404 when the account is missing", async () => {
    mocks.enable.mockResolvedValue({ success: false, reason: "not_found" })

    await expect(
      setTiktokPersonalHistorySync({ ...ref, enabled: true }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })
})
