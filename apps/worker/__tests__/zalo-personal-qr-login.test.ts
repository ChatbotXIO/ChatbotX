import { beforeEach, describe, expect, it, vi } from "vitest"

const store = vi.hoisted(() => ({
  getById: vi.fn(),
  update: vi.fn(),
  isCancelRequested: vi.fn(),
}))
const connectFromQr = vi.hoisted(() => vi.fn())
const recordConnectionAuthorization = vi.hoisted(() => vi.fn())
const findOwnerUserIdByWorkspaceId = vi.hoisted(() => vi.fn())
const runZaloQrLogin = vi.hoisted(() => vi.fn())
const buildZaloPersonalAuth = vi.hoisted(() => vi.fn())

vi.mock("@chatbotx.io/business", () => ({
  TERMINAL_ZALO_PERSONAL_QR_STATUSES: new Set([
    "connected",
    "expired",
    "declined",
    "cancelled",
    "failed",
  ]),
  zaloPersonalQrSessionStore: store,
  integrationZaloPersonalService: { connectFromQr },
  userService: { recordConnectionAuthorization },
  workspaceMemberService: { findOwnerUserIdByWorkspaceId },
}))

vi.mock("@chatbotx.io/business/errors", () => {
  class ChatbotXException extends Error {
    code: string
    constructor(message: string, code: string) {
      super(message)
      this.code = code
    }
  }
  return { ChatbotXException }
})

vi.mock("@chatbotx.io/integration-zalo-personal", () => ({
  buildZaloPersonalAuth,
}))

vi.mock("@chatbotx.io/integration-zalo-personal/runtime", () => {
  class ZaloQrLoginError extends Error {
    reason: string
    constructor(reason: string) {
      super(reason)
      this.reason = reason
    }
  }
  return { runZaloQrLogin, ZaloQrLoginError }
})

const { processZaloPersonalQrLogin } = await import(
  "../src/zalo-personal/qr-login"
)
const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const { ZaloQrLoginError } = await import(
  "@chatbotx.io/integration-zalo-personal/runtime"
)

const pendingSession = {
  id: "s1",
  workspaceId: "w1",
  userId: "u1",
  status: "pending",
}

const loginResult = {
  zaloUserId: "uid-1",
  session: { cookie: [{}], imei: "i", userAgent: "ua" },
  profile: { displayName: "Lan", avatar: null, phoneNumber: null },
}

beforeEach(() => {
  vi.clearAllMocks()
  store.getById.mockResolvedValue(pendingSession)
  store.isCancelRequested.mockResolvedValue(false)
  findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-1")
  buildZaloPersonalAuth.mockResolvedValue({ authType: "custom" })
})

describe("processZaloPersonalQrLogin", () => {
  it("publishes the QR, stores the account and records the authorization", async () => {
    runZaloQrLogin.mockImplementation(async ({ onEvent }) => {
      await onEvent({ type: "qr", image: "PNG", expiresAt: 1_700_000_000_000 })
      await onEvent({ type: "scanned", displayName: "Lan", avatar: null })
      return loginResult
    })
    connectFromQr.mockResolvedValue({
      integrationId: "i1",
      inboxId: "in1",
      reconnected: false,
    })

    await processZaloPersonalQrLogin("s1")

    expect(store.update).toHaveBeenCalledWith("s1", {
      status: "qr",
      qrImage: "PNG",
      qrExpiresAt: new Date(1_700_000_000_000).toISOString(),
    })
    expect(connectFromQr).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "w1",
        ownerId: "owner-1",
        actorUserId: "u1",
        zaloUserId: "uid-1",
      }),
    )
    expect(recordConnectionAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        provider: "zaloPersonal",
        phase: "authorizationObtained",
      }),
    )
    expect(store.update).toHaveBeenLastCalledWith("s1", {
      status: "connected",
      inboxId: "in1",
      integrationId: "i1",
      reconnected: false,
    })
  })

  it("records a re-scan of a known account as a reconnect", async () => {
    runZaloQrLogin.mockResolvedValue(loginResult)
    connectFromQr.mockResolvedValue({
      integrationId: "i1",
      inboxId: "in1",
      reconnected: true,
    })
    await processZaloPersonalQrLogin("s1")
    expect(recordConnectionAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "reconnectValidated" }),
    )
  })

  it("still reports connected when backing up the authorization fails", async () => {
    runZaloQrLogin.mockResolvedValue(loginResult)
    connectFromQr.mockResolvedValue({
      integrationId: "i1",
      inboxId: "in1",
      reconnected: false,
    })
    recordConnectionAuthorization.mockRejectedValueOnce(new Error("db down"))
    await processZaloPersonalQrLogin("s1")
    expect(store.update).toHaveBeenLastCalledWith(
      "s1",
      expect.objectContaining({ status: "connected", inboxId: "in1" }),
    )
  })

  it("ends an expired QR without failing the job", async () => {
    runZaloQrLogin.mockRejectedValue(new ZaloQrLoginError("expired"))
    await expect(processZaloPersonalQrLogin("s1")).resolves.toBeUndefined()
    expect(store.update).toHaveBeenLastCalledWith("s1", { status: "expired" })
    expect(connectFromQr).not.toHaveBeenCalled()
  })

  it("reports an account held by another workspace", async () => {
    runZaloQrLogin.mockResolvedValue(loginResult)
    connectFromQr.mockRejectedValue(
      new ChatbotXException("taken", "channelDuplicated"),
    )
    await processZaloPersonalQrLogin("s1")
    expect(store.update).toHaveBeenLastCalledWith("s1", {
      status: "failed",
      errorCode: "channelDuplicated",
    })
  })

  it("does not start a login the user already cancelled", async () => {
    store.isCancelRequested.mockResolvedValue(true)
    await processZaloPersonalQrLogin("s1")
    expect(runZaloQrLogin).not.toHaveBeenCalled()
    expect(store.update).toHaveBeenCalledWith("s1", { status: "cancelled" })
  })

  it("does nothing for a finished or missing login", async () => {
    store.getById.mockResolvedValue({ ...pendingSession, status: "connected" })
    await processZaloPersonalQrLogin("s1")
    store.getById.mockResolvedValue(null)
    await processZaloPersonalQrLogin("s1")
    expect(runZaloQrLogin).not.toHaveBeenCalled()
  })
})
