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
  switchActiveProxy: vi.fn(),
  setProxyRetry: vi.fn(),
  reactivate: vi.fn(),
  storedProxyUrls: vi.fn(),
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
    switchActiveProxy: mocks.switchActiveProxy,
    setProxyRetry: mocks.setProxyRetry,
    reactivate: mocks.reactivate,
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
vi.mock("@chatbotx.io/integration-zalo-personal", () => {
  const describe = (value: string) => {
    const url = new URL(value)
    return {
      host: url.hostname,
      port: Number(url.port),
      hasAuth: Boolean(url.username),
    }
  }
  const activeIndex = (auth: { proxyActive?: number }, count: number) =>
    (auth.proxyActive ?? 0) < count ? (auth.proxyActive ?? 0) : 0
  return {
    decryptZaloProxyUrls: () => mocks.storedProxyUrls(),
    readZaloProxyUrls: (auth: { proxy?: unknown }) =>
      auth.proxy ? mocks.storedProxyUrls() : Promise.resolve([]),
    describeZaloProxy: describe,
    encryptZaloProxyUrls: vi.fn(() => Promise.resolve({ iv: "new", tag: "t" })),
    zaloActiveProxyIndex: activeIndex,
    // Same walk as the real one: the one in use, then the next ones.
    pickWorkingZaloProxy: async (
      urls: string[],
      active: number,
      test: (url: string) => Promise<{ ok: boolean }>,
    ) => {
      for (let step = 0; step < urls.length; step++) {
        const index = (active + step) % urls.length
        if ((await test(urls[index] as string)).ok) {
          return { status: step === 0 ? "ok" : "switched", index }
        }
      }
      return { status: "allDead" }
    },
  }
})
vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const {
  reconnectZaloPersonalAccount,
  setZaloPersonalHistorySync,
  setZaloPersonalProxy,
  setZaloPersonalProxyRetry,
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
const SPARE_URL = "http://user:s3cret@203.0.113.8:8080"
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
  proxyActive: 0,
  proxyRetryMinutes: 15,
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

    expect(result).toEqual({
      ok: false,
      latencyMs: null,
      reason: "authFailed",
      results: [{ ok: false, latencyMs: null, reason: "authFailed" }],
    })
    expect(JSON.stringify(result)).not.toMatch(PASSWORD)
    expect(mocks.rateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ key: "ws-1" }),
    )
  })

  test("tests a list, one result per line, ok when one answers", async () => {
    proxyTester
      .mockResolvedValueOnce({ ok: false, reason: "timeout" })
      .mockResolvedValueOnce({ ok: true, latencyMs: 80 })

    const result = await testZaloPersonalProxy({
      workspaceId: "ws-1",
      proxyUrls: [PROXY_URL, SPARE_URL],
    })

    expect(result).toEqual({
      ok: true,
      latencyMs: 80,
      reason: null,
      results: [
        { ok: false, latencyMs: null, reason: "timeout" },
        { ok: true, latencyMs: 80, reason: null },
      ],
    })
    // Each proxy counts towards the limit.
    expect(mocks.rateLimit).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(result)).not.toMatch(PASSWORD)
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
    mocks.storedProxyUrls.mockResolvedValue([PROXY_URL])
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
      proxyActive: 0,
    })
    expect(account.proxy).toEqual({
      host: "203.0.113.7",
      port: 3128,
      hasAuth: true,
    })
    expect(JSON.stringify(account)).not.toMatch(PASSWORD)
  })

  test("keeps a dead proxy as a spare and uses the first that works", async () => {
    proxyTester
      .mockResolvedValueOnce({ ok: false, reason: "unreachable" })
      .mockResolvedValueOnce({ ok: true, latencyMs: 40 })
    mocks.storedProxyUrls.mockResolvedValue([PROXY_URL, SPARE_URL])
    mocks.getWithStatus.mockResolvedValue({
      ...accountWithStatus,
      proxyActive: 1,
    })

    const account = await setZaloPersonalProxy({
      ...ref,
      proxyUrls: [PROXY_URL, SPARE_URL],
    })

    expect(mocks.verifySession).toHaveBeenCalledWith({
      auth: expect.objectContaining({ proxyActive: 1 }),
    })
    expect(mocks.setProxy).toHaveBeenCalledWith({
      ...ref,
      proxy: { iv: "new", tag: "t" },
      proxyActive: 1,
    })
    expect(account.proxy).toEqual({
      host: "203.0.113.8",
      port: 8080,
      hasAuth: true,
    })
    expect(account.proxies.map((item) => item.active)).toEqual([false, true])
  })

  test("refuses a list with a private address, even next to a working one", async () => {
    proxyTester
      .mockResolvedValueOnce({ ok: true, latencyMs: 40 })
      .mockResolvedValueOnce({ ok: false, reason: "blocked" })

    await expect(
      setZaloPersonalProxy({ ...ref, proxyUrls: [PROXY_URL, SPARE_URL] }),
    ).rejects.toMatchObject({ code: "zaloPersonalProxyFailed" })
    expect(mocks.setProxy).not.toHaveBeenCalled()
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

describe("reconnectZaloPersonalAccount", () => {
  const withProxy = accountRow({
    auth: {
      authType: "custom",
      zaloUserId: "uid-1",
      session: { iv: "s" },
      proxy: { iv: "p" },
    },
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findById.mockResolvedValue(withProxy)
    mocks.getWithStatus.mockResolvedValue(accountWithStatus)
    mocks.verifySession.mockResolvedValue({ zaloUserId: "uid-1" })
    mocks.storedProxyUrls.mockResolvedValue([PROXY_URL, SPARE_URL])
  })

  test("moves to the next working proxy, then checks the login through it", async () => {
    proxyTester
      .mockResolvedValueOnce({ ok: false, reason: "timeout" })
      .mockResolvedValueOnce({ ok: true, latencyMs: 40 })

    await reconnectZaloPersonalAccount(ref)

    expect(mocks.switchActiveProxy).toHaveBeenCalledWith({
      ...ref,
      proxy: { iv: "p" },
      index: 1,
    })
    expect(mocks.verifySession).toHaveBeenCalledWith({
      auth: expect.objectContaining({ proxyActive: 1 }),
    })
    expect(mocks.reactivate).toHaveBeenCalledWith(ref)
  })

  test("counts only the proxy tests that actually run", async () => {
    proxyTester.mockResolvedValue({ ok: true, latencyMs: 40 })

    await reconnectZaloPersonalAccount(ref)

    // The first proxy works: the spare one is never tested nor counted.
    expect(proxyTester).toHaveBeenCalledTimes(1)
    expect(mocks.rateLimit).toHaveBeenCalledTimes(1)
  })

  test("refuses to resume when no proxy works", async () => {
    proxyTester.mockResolvedValue({ ok: false, reason: "unreachable" })

    await expect(reconnectZaloPersonalAccount(ref)).rejects.toMatchObject({
      code: "zaloPersonalProxyFailed",
    })
    expect(mocks.verifySession).not.toHaveBeenCalled()
    expect(mocks.reactivate).not.toHaveBeenCalled()
  })

  test("resumes an account without a proxy without testing anything", async () => {
    mocks.findById.mockResolvedValue(accountRow())

    await reconnectZaloPersonalAccount(ref)

    expect(proxyTester).not.toHaveBeenCalled()
    expect(mocks.reactivate).toHaveBeenCalledWith(ref)
  })
})

describe("setZaloPersonalProxyRetry", () => {
  test("stores the interval, or null to turn it off", async () => {
    vi.clearAllMocks()
    mocks.getWithStatus.mockResolvedValue(accountWithStatus)
    mocks.storedProxyUrls.mockResolvedValue([PROXY_URL])

    await setZaloPersonalProxyRetry({ ...ref, retryAfterMinutes: 30 })
    await setZaloPersonalProxyRetry({ ...ref, retryAfterMinutes: null })

    expect(mocks.setProxyRetry).toHaveBeenNthCalledWith(1, {
      ...ref,
      minutes: 30,
    })
    expect(mocks.setProxyRetry).toHaveBeenNthCalledWith(2, {
      ...ref,
      minutes: null,
    })
  })
})
