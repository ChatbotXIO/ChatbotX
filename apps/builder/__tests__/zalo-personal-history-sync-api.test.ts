// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  enable: vi.fn(),
  disable: vi.fn(),
  findIntegrationForCoexist: vi.fn(),
  findLatestRun: vi.fn(),
  record: vi.fn(),
  findById: vi.fn(),
  setProxy: vi.fn(),
  markSessionExpired: vi.fn(),
  getWithStatus: vi.fn(),
  verifySession: vi.fn(),
  rateLimit: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  coexistService: {
    enable: mocks.enable,
    disable: mocks.disable,
    findIntegrationForCoexist: mocks.findIntegrationForCoexist,
    findLatestRun: mocks.findLatestRun,
  },
  integrationZaloPersonalService: {
    findById: mocks.findById,
    setProxy: mocks.setProxy,
    markSessionExpired: mocks.markSessionExpired,
    getWithStatus: mocks.getWithStatus,
  },
  workspaceService: {},
  zaloPersonalQrSessionStore: {},
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: mocks.record },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueZaloPersonalQrLogin: vi.fn(),
}))
vi.mock("@/features/channel-connect/lib/resolve-connect-owner", () => ({
  resolveConnectOwnerId: vi.fn(),
}))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  assertChannelCreatable: vi.fn(),
}))
vi.mock("@/integration", () => ({
  integrations: {
    zaloPersonal: {
      runAction: (_name: string, props: unknown) => mocks.verifySession(props),
    },
  },
}))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: mocks.rateLimit,
}))
vi.mock("@chatbotx.io/integration-zalo-personal", () => ({
  decryptZaloProxyUrl: vi.fn(() =>
    Promise.resolve("http://user:s3cret@203.0.113.7:3128"),
  ),
  describeZaloProxy: () => ({ host: "203.0.113.7", port: 3128, hasAuth: true }),
  encryptZaloProxyUrl: vi.fn(() => Promise.resolve({ iv: "new", tag: "t" })),
}))
vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const {
  setZaloPersonalHistorySync,
  setZaloPersonalProxy,
  testZaloPersonalProxy,
} = await import(
  "@/features/integration-zalo-personal/lib/manage-zalo-personal"
)
const { registerZaloProxyTester } = await import(
  "@/features/integration-zalo-personal/lib/zalo-proxy-tester"
)
const { ChannelError, ChannelErrorCategory } = await import("@chatbotx.io/sdk")

const proxyTester = vi.fn()
registerZaloProxyTester(proxyTester)

const PROXY_URL = "http://user:s3cret@203.0.113.7:3128"
const PASSWORD = /s3cret/

const accountRow = (overrides: Record<string, unknown> = {}) => ({
  id: "int-1",
  workspaceId: "ws-1",
  zaloUserId: "uid-1",
  coexistEnabled: false,
  auth: { authType: "custom", zaloUserId: "uid-1", session: { iv: "s" } },
  ...overrides,
})

const accountWithStatus = {
  id: "int-1",
  inboxId: "inbox-1",
  zaloUserId: "uid-1",
  name: "Lan",
  avatar: null,
  phoneNumber: null,
  lastConnectedAt: null,
  createdAt: new Date(0),
  lastError: null,
  status: "connected",
  proxy: { iv: "new", tag: "t" },
}

const ref = { workspaceId: "ws-1", id: "int-1" }

describe("setZaloPersonalHistorySync", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findById.mockResolvedValue(
      accountRow({
        auth: {
          authType: "custom",
          zaloUserId: "uid-1",
          session: { iv: "s" },
          proxy: { iv: "p" },
        },
      }),
    )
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

describe("setZaloPersonalHistorySync without a proxy", () => {
  test("refuses to start a sync with 409 zaloPersonalProxyRequired", async () => {
    vi.clearAllMocks()
    mocks.findById.mockResolvedValue(accountRow())

    await expect(
      setZaloPersonalHistorySync({ ...ref, enabled: true }),
    ).rejects.toMatchObject({
      code: "zaloPersonalProxyRequired",
      httpStatusCode: 409,
    })
    expect(mocks.enable).not.toHaveBeenCalled()
  })

  test("still lets a running sync be stopped", async () => {
    vi.clearAllMocks()
    mocks.disable.mockResolvedValue({ success: true })
    mocks.findIntegrationForCoexist.mockResolvedValue({
      channel: "zaloPersonal",
      coexistEnabled: false,
      coexistAiReadsSyncedHistory: false,
    })
    mocks.findLatestRun.mockResolvedValue(null)

    await setZaloPersonalHistorySync({ ...ref, enabled: false })

    expect(mocks.disable).toHaveBeenCalled()
    expect(mocks.findById).not.toHaveBeenCalled()
  })
})

describe("testZaloPersonalProxy", () => {
  beforeEach(() => vi.clearAllMocks())

  test("reports the outcome without the URL, after the rate limit", async () => {
    proxyTester.mockResolvedValue({ ok: false, reason: "authFailed" })

    const result = await testZaloPersonalProxy({
      workspaceId: "ws-1",
      proxyUrl: PROXY_URL,
    })

    expect(result).toEqual({ ok: false, latencyMs: null, reason: "authFailed" })
    expect(JSON.stringify(result)).not.toMatch(PASSWORD)
    expect(mocks.rateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ key: "ws-1" }),
    )
  })

  test("does not test once the workspace is rate limited", async () => {
    mocks.rateLimit.mockRejectedValueOnce(new Error("Too many requests"))

    await expect(
      testZaloPersonalProxy({ workspaceId: "ws-1", proxyUrl: PROXY_URL }),
    ).rejects.toThrow("Too many requests")
    expect(proxyTester).not.toHaveBeenCalled()
  })
})

describe("setZaloPersonalProxy", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findById.mockResolvedValue(accountRow())
    mocks.getWithStatus.mockResolvedValue(accountWithStatus)
    proxyTester.mockResolvedValue({ ok: true, latencyMs: 40 })
    mocks.verifySession.mockResolvedValue({ zaloUserId: "uid-1" })
  })

  test("tests the proxy, checks the login through it, then saves it", async () => {
    const account = await setZaloPersonalProxy({ ...ref, proxyUrl: PROXY_URL })

    expect(proxyTester).toHaveBeenCalledWith(PROXY_URL)
    expect(mocks.verifySession).toHaveBeenCalledWith({
      auth: expect.objectContaining({ proxy: { iv: "new", tag: "t" } }),
    })
    // Only the encrypted blob reaches the service, never the URL.
    expect(mocks.setProxy).toHaveBeenCalledWith({
      ...ref,
      proxy: { iv: "new", tag: "t" },
    })
    expect(account.proxy).toEqual({
      host: "203.0.113.7",
      port: 3128,
      hasAuth: true,
    })
    expect(JSON.stringify(account)).not.toMatch(PASSWORD)
  })

  test("saves nothing when the proxy does not work", async () => {
    proxyTester.mockResolvedValue({ ok: false, reason: "unreachable" })

    await expect(
      setZaloPersonalProxy({ ...ref, proxyUrl: PROXY_URL }),
    ).rejects.toMatchObject({ code: "zaloPersonalProxyFailed" })
    expect(mocks.verifySession).not.toHaveBeenCalled()
    expect(mocks.setProxy).not.toHaveBeenCalled()
  })

  test("keeps the proxy and asks for a QR scan when Zalo refuses the login", async () => {
    mocks.verifySession.mockRejectedValue(
      new ChannelError("refused", ChannelErrorCategory.AUTH_FAILED),
    )

    await expect(
      setZaloPersonalProxy({ ...ref, proxyUrl: PROXY_URL }),
    ).rejects.toMatchObject({
      code: "zaloPersonalSessionExpired",
      httpStatusCode: 409,
    })
    expect(mocks.setProxy).toHaveBeenCalledWith(
      expect.objectContaining({ proxy: { iv: "new", tag: "t" } }),
    )
    expect(mocks.markSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining(ref),
    )
  })

  test("saves nothing when Zalo cannot be reached right now", async () => {
    mocks.verifySession.mockRejectedValue(
      new ChannelError("down", ChannelErrorCategory.NETWORK_ERROR),
    )

    await expect(
      setZaloPersonalProxy({ ...ref, proxyUrl: PROXY_URL }),
    ).rejects.toMatchObject({ code: "zaloPersonalUnavailable" })
    expect(mocks.setProxy).not.toHaveBeenCalled()
  })

  test("removing the proxy stops a running old message sync", async () => {
    mocks.findById.mockResolvedValue(accountRow({ coexistEnabled: true }))
    mocks.getWithStatus.mockResolvedValue({ ...accountWithStatus, proxy: null })

    const account = await setZaloPersonalProxy({ ...ref, proxyUrl: null })

    expect(proxyTester).not.toHaveBeenCalled()
    expect(mocks.setProxy).toHaveBeenCalledWith(
      expect.objectContaining({ proxy: null }),
    )
    expect(mocks.disable).toHaveBeenCalledWith(
      expect.objectContaining({ integrationId: "int-1" }),
    )
    expect(account.proxy).toBeNull()
  })
})
