import { beforeEach, describe, expect, test, vi } from "vitest"

const BETWEEN_PATTERN = /between 1 and 30/
const HTTPS_PATTERN = /https/
const SIGNATURE_PATTERN = /^sha256=[0-9a-f]{64}$/
const SIGNATURE_PREFIX_PATTERN = /^sha256=/
const HEX_64_PATTERN = /^[0-9a-f]{64}$/

const mocks = vi.hoisted(() => ({
  insert: vi.fn(async (values: Record<string, unknown>) => ({
    ...values,
    createdAt: new Date(),
  })),
  claimDueCallbacks: vi.fn(),
  markCallbackDelivered: vi.fn(async () => undefined),
  extendCallbackLease: vi.fn(async () => undefined),
  recordCallbackFailure: vi.fn(async () => undefined),
  listExpiredUnrecorded: vi.fn(),
  recordExpiry: vi.fn(),
  purgeFinished: vi.fn(async () => 0),
  findById: vi.fn(),
  pinnedPost: vi.fn(),
  checkSsrfSafety: vi.fn(),
  audit: vi.fn(async () => undefined),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  connectLinkRepository: {
    insert: mocks.insert,
    claimDueCallbacks: mocks.claimDueCallbacks,
    markCallbackDelivered: mocks.markCallbackDelivered,
    extendCallbackLease: mocks.extendCallbackLease,
    recordCallbackFailure: mocks.recordCallbackFailure,
    listExpiredUnrecorded: mocks.listExpiredUnrecorded,
    recordExpiry: mocks.recordExpiry,
    purgeFinished: mocks.purgeFinished,
    findById: mocks.findById,
  },
}))
vi.mock("@chatbotx.io/database/partials", () => ({
  CONNECT_LINK_DEFAULT_TTL_DAYS: 7,
  CONNECT_LINK_MAX_TTL_DAYS: 30,
}))
vi.mock("@chatbotx.io/utils", () => ({ createId: () => "link-1" }))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: {
    encryptObject: vi.fn(async (value: unknown) => ({ sealed: value })),
    decryptObject: vi.fn(async (data: { sealed: unknown }) => data.sealed),
  },
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: mocks.audit,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock("../src/net/ssrf-guard", () => ({
  checkSsrfSafety: mocks.checkSsrfSafety,
}))
vi.mock("../src/net/pinned-fetch", () => ({ pinnedPost: mocks.pinnedPost }))

const { connectLinkService, deriveConnectLinkStatus } = await import(
  "../src/connect-link/service"
)
const {
  buildCallbackEvent,
  callbackBackoffSeconds,
  deliverDueConnectLinkCallbacks,
  signCallbackBody,
  sweepConnectLinks,
} = await import("../src/connect-link/callback-delivery")

const NOW = new Date()
const future = new Date(NOW.getTime() + 60_000)
const past = new Date(NOW.getTime() - 60_000)

const baseLink = {
  id: "link-1",
  workspaceId: "ws-1",
  provider: "instagram",
  revokedAt: null,
  consumedAt: null,
  expiresAt: future,
  activeSessionId: null,
  expiredRecordedAt: null,
  resultConnectionId: null,
  resultInboxId: null,
  resultExternalAccountId: null,
  callbackUrl: "https://agency.example/hook",
  callbackSecretEncrypted: { sealed: { secret: "s3cret" } },
  callbackAttempts: 0,
}

describe("deriveConnectLinkStatus", () => {
  test("is pending for an unopened link", () => {
    expect(deriveConnectLinkStatus(baseLink, NOW)).toBe("pending")
  })
  test("is in_progress while a session is bound", () => {
    expect(
      deriveConnectLinkStatus({ ...baseLink, activeSessionId: "s" }, NOW),
    ).toBe("in_progress")
  })
  test("revoked wins over consumed and expired", () => {
    expect(
      deriveConnectLinkStatus(
        { ...baseLink, revokedAt: past, consumedAt: past, expiresAt: past },
        NOW,
      ),
    ).toBe("revoked")
  })
  test("consumed wins over expired", () => {
    expect(
      deriveConnectLinkStatus(
        { ...baseLink, consumedAt: past, expiresAt: past },
        NOW,
      ),
    ).toBe("connected")
  })
  test("is expired past the deadline", () => {
    expect(deriveConnectLinkStatus({ ...baseLink, expiresAt: past }, NOW)).toBe(
      "expired",
    )
  })
})

describe("connectLinkService.create", () => {
  beforeEach(() => vi.clearAllMocks())

  test("stores only the token hash and returns the plaintext once", async () => {
    const { link, token } = await connectLinkService.create({
      workspaceId: "ws-1",
      provider: "instagram",
      issuerTokenId: "tok-1",
    })
    const stored = mocks.insert.mock.calls[0][0]
    expect(token.startsWith("cbx_cl_")).toBe(true)
    expect(stored.tokenHash).toMatch(HEX_64_PATTERN)
    expect(JSON.stringify(stored)).not.toContain(token)
    expect(link.purpose).toBe("connect")
  })

  test("defaults to a 7-day lifetime", async () => {
    await connectLinkService.create({
      workspaceId: "ws-1",
      provider: "tiktok",
      issuerTokenId: "tok-1",
    })
    const { expiresAt } = mocks.insert.mock.calls[0][0] as { expiresAt: Date }
    const days = (expiresAt.getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(6.99)
    expect(days).toBeLessThan(7.01)
  })

  test("rejects a lifetime beyond 30 days", async () => {
    await expect(
      connectLinkService.create({
        workspaceId: "ws-1",
        provider: "tiktok",
        expiresInDays: 31,
        issuerTokenId: "tok-1",
      }),
    ).rejects.toThrow(BETWEEN_PATTERN)
  })

  test("rejects an oversized callback URL", async () => {
    await expect(
      connectLinkService.create({
        workspaceId: "ws-1",
        provider: "tiktok",
        callbackUrl: `https://agency.example/${"a".repeat(2100)}`,
        issuerTokenId: "tok-1",
      }),
    ).rejects.toThrow(HTTPS_PATTERN)
  })

  test("rejects a non-https callback URL", async () => {
    await expect(
      connectLinkService.create({
        workspaceId: "ws-1",
        provider: "tiktok",
        callbackUrl: "http://agency.example/hook",
        issuerTokenId: "tok-1",
      }),
    ).rejects.toThrow(HTTPS_PATTERN)
  })

  test("returns a callback secret only when a callback URL is set", async () => {
    const withUrl = await connectLinkService.create({
      workspaceId: "ws-1",
      provider: "tiktok",
      callbackUrl: "https://agency.example/hook",
      issuerTokenId: "tok-1",
    })
    const without = await connectLinkService.create({
      workspaceId: "ws-1",
      provider: "tiktok",
      issuerTokenId: "tok-1",
    })
    expect(withUrl.callbackSecret).toBeTruthy()
    expect(without.callbackSecret).toBeNull()
  })

  test("marks a link with a reconnect target as a reconnect", async () => {
    const { link } = await connectLinkService.create({
      workspaceId: "ws-1",
      provider: "instagram",
      reconnectConnectionId: "conn-1",
      issuerTokenId: "tok-1",
    })
    expect(link.purpose).toBe("reconnect")
  })
})

describe("callback events", () => {
  test("eventId is stable per link and terminal status", () => {
    const connected = buildCallbackEvent({
      ...baseLink,
      consumedAt: past,
      resultConnectionId: "c1",
    } as never)
    expect(connected?.eventId).toBe("link-1:connected")
    expect(connected?.connectionId).toBe("c1")
    expect(
      buildCallbackEvent({
        ...baseLink,
        expiresAt: past,
        expiredRecordedAt: past,
      } as never)?.eventId,
    ).toBe("link-1:expired")
  })
  test("a pending link has no event", () => {
    expect(buildCallbackEvent(baseLink as never)).toBeNull()
  })
  test("signature covers the timestamp and the body", async () => {
    const a = await signCallbackBody({
      secret: "k",
      timestamp: "1",
      body: "{}",
    })
    const b = await signCallbackBody({
      secret: "k",
      timestamp: "2",
      body: "{}",
    })
    const c = await signCallbackBody({
      secret: "k",
      timestamp: "1",
      body: "{ }",
    })
    expect(a).toMatch(SIGNATURE_PATTERN)
    expect(new Set([a, b, c]).size).toBe(3)
  })
  test("backoff doubles and caps", () => {
    expect(callbackBackoffSeconds(0)).toBe(30)
    expect(callbackBackoffSeconds(1)).toBe(60)
    expect(callbackBackoffSeconds(30)).toBe(6 * 60 * 60)
  })
})

describe("deliverDueConnectLinkCallbacks", () => {
  const due = { ...baseLink, consumedAt: past }
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.claimDueCallbacks.mockResolvedValue([due])
    mocks.checkSsrfSafety.mockResolvedValue({
      unsafe: false,
      resolvedIps: ["203.0.113.10"],
    })
  })

  test("delivers with a signature and the stable event id", async () => {
    mocks.pinnedPost.mockResolvedValue({ status: 204 })
    const totals = await deliverDueConnectLinkCallbacks({})
    expect(totals.delivered).toBe(1)
    const call = mocks.pinnedPost.mock.calls[0][0]
    expect(call.address).toBe("203.0.113.10")
    expect(call.headers["x-chatbotx-event-id"]).toBe("link-1:connected")
    expect(call.headers["x-chatbotx-signature"]).toMatch(
      SIGNATURE_PREFIX_PATTERN,
    )
    expect(mocks.markCallbackDelivered).toHaveBeenCalledWith({ id: "link-1" })
  })

  test("a throwing isBlocked on one row does not stall the next row", async () => {
    mocks.claimDueCallbacks.mockResolvedValue([
      { ...due, id: "bad" },
      { ...due, id: "good" },
    ])
    mocks.pinnedPost.mockResolvedValue({ status: 204 })
    const isBlocked = vi
      .fn()
      .mockRejectedValueOnce(new Error("lookup failed"))
      .mockResolvedValueOnce(false)
    const totals = await deliverDueConnectLinkCallbacks({ isBlocked })
    expect(totals.retried).toBe(1)
    expect(totals.delivered).toBe(1)
    expect(mocks.markCallbackDelivered).toHaveBeenCalledWith({ id: "good" })
  })

  test("retries a failing endpoint with the same event id", async () => {
    mocks.pinnedPost.mockResolvedValue({ status: 500 })
    const totals = await deliverDueConnectLinkCallbacks({})
    expect(totals.retried).toBe(1)
    expect(mocks.recordCallbackFailure).toHaveBeenCalledWith({
      id: "link-1",
      retryInSeconds: 60,
      giveUp: false,
    })
  })

  test("gives up after the last attempt", async () => {
    mocks.claimDueCallbacks.mockResolvedValue([{ ...due, callbackAttempts: 7 }])
    mocks.pinnedPost.mockResolvedValue({ status: 500 })
    const totals = await deliverDueConnectLinkCallbacks({})
    expect(totals.gaveUp).toBe(1)
  })

  test("never posts to an SSRF-unsafe host, and retries instead of dropping the event", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({ unsafe: true })
    const totals = await deliverDueConnectLinkCallbacks({})
    expect(mocks.pinnedPost).not.toHaveBeenCalled()
    // A transient DNS failure looks identical to a blocked address.
    expect(totals.retried).toBe(1)
    expect(totals.gaveUp).toBe(0)
  })

  test("a row whose secret cannot be decrypted is given up and the batch continues", async () => {
    const { encryptUtils } = await import("@chatbotx.io/encryption")
    vi.mocked(encryptUtils.decryptObject).mockRejectedValueOnce(
      new Error("bad ciphertext"),
    )
    mocks.claimDueCallbacks.mockResolvedValue([due, { ...due, id: "link-2" }])
    mocks.pinnedPost.mockResolvedValue({ status: 204 })
    const totals = await deliverDueConnectLinkCallbacks({})
    expect(totals.gaveUp).toBe(1)
    expect(totals.delivered).toBe(1)
    expect(mocks.recordCallbackFailure).toHaveBeenCalledWith(
      expect.objectContaining({ id: "link-1", giveUp: true }),
    )
    expect(mocks.markCallbackDelivered).toHaveBeenCalledWith({ id: "link-2" })
  })

  test("renews the claim before each delivery", async () => {
    mocks.pinnedPost.mockResolvedValue({ status: 204 })
    await deliverDueConnectLinkCallbacks({})
    expect(mocks.extendCallbackLease).toHaveBeenCalledWith({
      id: "link-1",
      leaseSeconds: 120,
    })
  })

  test("skips a blocked workspace without touching its row", async () => {
    const totals = await deliverDueConnectLinkCallbacks({
      isBlocked: async () => true,
    })
    expect(mocks.pinnedPost).not.toHaveBeenCalled()
    expect(mocks.markCallbackDelivered).not.toHaveBeenCalled()
    expect(totals).toEqual({ delivered: 0, retried: 0, gaveUp: 0 })
  })
})

describe("sweepConnectLinks", () => {
  test("records each expiry once", async () => {
    mocks.listExpiredUnrecorded.mockResolvedValue([{ id: "a" }, { id: "b" }])
    mocks.recordExpiry.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const result = await sweepConnectLinks()
    expect(result.expired).toBe(1)
  })

  test("a throwing recordExpiry does not stop later rows or the purge", async () => {
    mocks.purgeFinished.mockClear()
    mocks.recordExpiry.mockReset()
    mocks.listExpiredUnrecorded.mockResolvedValue([{ id: "a" }, { id: "b" }])
    mocks.recordExpiry
      .mockRejectedValueOnce(new Error("poison row"))
      .mockResolvedValueOnce(true)
    const result = await sweepConnectLinks()
    expect(result.expired).toBe(1)
    expect(mocks.recordExpiry).toHaveBeenCalledTimes(2)
    expect(mocks.purgeFinished).toHaveBeenCalledTimes(1)
  })
})

describe("connectLinkService.findByBrowserCookie", () => {
  test("a malformed cookie never reaches the repository", async () => {
    mocks.findById.mockClear()
    expect(
      await connectLinkService.findByBrowserCookie("abc.x"),
    ).toBeUndefined()
    expect(mocks.findById).not.toHaveBeenCalled()
  })
})
