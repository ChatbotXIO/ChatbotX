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
  integrationZaloPersonalService: {},
  workspaceService: {},
  zaloPersonalQrSessionStore: {},
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: mocks.record },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  ZaloPersonalJobAction: {},
  zaloPersonalQrLoginJobId: vi.fn(),
  zaloPersonalQueue: {},
}))
vi.mock("@/features/channel-connect/lib/resolve-connect-owner", () => ({
  resolveConnectOwnerId: vi.fn(),
}))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  assertChannelCreatable: vi.fn(),
}))
vi.mock("@/integration", () => ({ integrations: {} }))
vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { setZaloPersonalHistorySync } = await import(
  "@/features/integration-zalo-personal/lib/manage-zalo-personal"
)

const ref = { workspaceId: "ws-1", id: "int-1" }

describe("setZaloPersonalHistorySync", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findIntegrationForCoexist.mockResolvedValue({
      channel: "zaloPersonal",
      coexistEnabled: true,
      coexistAiReadsSyncedHistory: true,
    })
    mocks.findLatestRun.mockResolvedValue(null)
  })

  test("keeps the stored AI choice when the caller leaves it out", async () => {
    mocks.enable.mockResolvedValue({ success: true, runId: "run-1" })

    await setZaloPersonalHistorySync({ ...ref, enabled: true })

    expect(mocks.enable).toHaveBeenCalledWith(
      expect.objectContaining({ aiReadsSyncedHistory: undefined }),
    )
  })

  test("passes an explicit AI choice through", async () => {
    mocks.enable.mockResolvedValue({ success: true, runId: "run-1" })

    await setZaloPersonalHistorySync({
      ...ref,
      enabled: true,
      aiReadsSyncedHistory: false,
    })

    expect(mocks.enable).toHaveBeenCalledWith(
      expect.objectContaining({ aiReadsSyncedHistory: false }),
    )
  })

  test("answers 409, not 404, while a contact import holds the inbox", async () => {
    mocks.enable.mockResolvedValue({
      success: false,
      reason: "contact_import_running",
    })

    await expect(
      setZaloPersonalHistorySync({ ...ref, enabled: true }),
    ).rejects.toMatchObject({
      code: "coexistContactImportRunning",
      httpStatusCode: 409,
    })
  })

  test("still answers 404 when the account is missing", async () => {
    mocks.enable.mockResolvedValue({ success: false, reason: "not_found" })

    await expect(
      setZaloPersonalHistorySync({ ...ref, enabled: true }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })
})
