import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getById: vi.fn(),
  isCancelRequested: vi.fn(),
  update: vi.fn(),
  decryptProxies: vi.fn(),
  findWorkingProxy: vi.fn(),
  lookupGeo: vi.fn(),
  runLogin: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))

const { FakeQrLoginError } = vi.hoisted(() => ({
  FakeQrLoginError: class extends Error {
    readonly reason: string
    constructor(reason: string, message: string) {
      super(message)
      this.reason = reason
    }
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  integrationTiktokPersonalService: {
    findById: vi.fn(),
    connectFromQr: vi.fn(),
  },
  TERMINAL_TIKTOK_PERSONAL_QR_STATUSES: new Set([
    "connected",
    "expired",
    "cancelled",
    "failed",
  ]),
  tiktokPersonalQrSessionStore: {
    getById: mocks.getById,
    isCancelRequested: mocks.isCancelRequested,
    update: mocks.update,
  },
  userService: { recordConnectionAuthorization: vi.fn() },
  workspaceMemberService: { findOwnerUserIdByWorkspaceId: vi.fn() },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class extends Error {},
}))
vi.mock("@chatbotx.io/integration-tiktok-personal", () => ({
  buildTiktokPersonalAuth: vi.fn(),
  decryptTiktokProxyUrls: mocks.decryptProxies,
  describeTiktokProxy: () => ({ host: "vn.proxy", port: 8080, hasAuth: true }),
  encryptTiktokProxyUrls: vi.fn(),
  readTiktokProxyUrls: vi.fn(),
  tiktokActiveProxyIndex: () => 0,
}))
vi.mock("@chatbotx.io/integration-tiktok-personal/proxy-check", () => ({
  findWorkingTiktokProxy: mocks.findWorkingProxy,
  lookupTiktokProxyGeo: mocks.lookupGeo,
}))
vi.mock("@chatbotx.io/integration-tiktok-personal/runtime", () => ({
  runTiktokQrLogin: mocks.runLogin,
  TIKTOK_QR_LOGIN_DEADLINE_MS: 180_000,
  TiktokQrLoginError: FakeQrLoginError,
}))
vi.mock("../src/env", () => ({ env: { TIKTOK_PERSONAL_QR_CONCURRENCY: 3 } }))
vi.mock("../src/lib/logger", () => ({
  logger: { info: mocks.info, warn: mocks.warn, error: mocks.error },
}))
vi.mock("../src/tiktok-personal/qr-verify", () => ({
  createTiktokQrVerifyHandler: vi.fn(),
}))

import { processTiktokPersonalQrLogin } from "../src/tiktok-personal/qr-login"

const LOGIN = {
  id: "login-1",
  workspaceId: "ws-1",
  userId: "user-1",
  status: "pending",
  errorCode: null,
  proxy: { sealed: true },
  rescanAccountId: null,
  createdAt: new Date().toISOString(),
}
const PROXY_URL = "http://u:s3cret@vn.proxy:8080"
const PASSWORD = /s3cret/

/** The log call with this message, or undefined. */
const logged = (fn: ReturnType<typeof vi.fn>, message: string) =>
  fn.mock.calls.find((call) => call[1] === message)?.[0]

describe("TikTok personal QR login job logs", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getById.mockResolvedValue(LOGIN)
    mocks.isCancelRequested.mockResolvedValue(false)
    mocks.decryptProxies.mockResolvedValue([PROXY_URL])
  })

  it("logs why each proxy failed when none answers", async () => {
    const attempts = [
      {
        index: 0,
        proxy: "vn.proxy:8080",
        ok: false,
        reason: "authFailed",
        detail: "status 407",
      },
    ]
    mocks.findWorkingProxy.mockResolvedValue({ status: "allDead", attempts })

    await processTiktokPersonalQrLogin(LOGIN.id)

    expect(
      logged(mocks.warn, "No proxy of the TikTok personal QR login answers"),
    ).toMatchObject({
      qrLoginId: LOGIN.id,
      rescan: false,
      proxyAttempts: attempts,
    })
    expect(mocks.update).toHaveBeenCalledWith(LOGIN.id, {
      status: "failed",
      errorCode: "proxyFailed",
    })
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toMatch(PASSWORD)
  })

  it("tells a login the poll ended as qrNotReady from a cancel by the person", async () => {
    mocks.findWorkingProxy.mockResolvedValue({
      status: "ok",
      index: 0,
      proxy: { url: PROXY_URL, address: "203.0.113.7" },
      attempts: [],
    })
    mocks.lookupGeo.mockResolvedValue(null)
    // The poll already ended the login: the store keeps that outcome.
    const ended = { ...LOGIN, status: "failed", errorCode: "qrNotReady" }
    mocks.update.mockResolvedValue(ended)
    mocks.runLogin.mockImplementation(async (input) => {
      await input.onEvent({
        type: "qr",
        image: "data:image/png;base64,AA",
        expiresAt: Date.now() + 60_000,
      })
      throw new FakeQrLoginError("cancelled", "Login aborted")
    })

    await processTiktokPersonalQrLogin(LOGIN.id)

    expect(
      logged(
        mocks.warn,
        "TikTok personal QR login step not shown: the login is in another state",
      ),
    ).toMatchObject({ event: "qr", status: "failed", errorCode: "qrNotReady" })
    expect(logged(mocks.info, "TikTok personal QR login ended")).toMatchObject({
      qrLoginId: LOGIN.id,
      stage: "chrome",
      outcome: "cancelled",
    })
    expect(
      logged(
        mocks.warn,
        "TikTok personal QR login had already ended otherwise; the person saw that outcome",
      ),
    ).toMatchObject({
      outcome: "cancelled",
      shownStatus: "failed",
      shownErrorCode: "qrNotReady",
    })
  })

  it("logs how a login ended before writing it, so a Redis failure cannot hide it", async () => {
    mocks.findWorkingProxy.mockResolvedValue({
      status: "ok",
      index: 0,
      proxy: { url: PROXY_URL, address: "203.0.113.7" },
      attempts: [],
    })
    mocks.lookupGeo.mockResolvedValue(null)
    mocks.runLogin.mockRejectedValue(
      new FakeQrLoginError("captchaRequired", "TikTok asks for a captcha"),
    )
    mocks.update.mockRejectedValue(new Error("Redis down"))

    await expect(processTiktokPersonalQrLogin(LOGIN.id)).rejects.toThrow(
      "Redis down",
    )

    expect(logged(mocks.info, "TikTok personal QR login ended")).toMatchObject({
      outcome: "failed",
      errorCode: "captchaRequired",
      stage: "chrome",
    })
  })
})
