import { beforeEach, describe, expect, test, vi } from "vitest"

const BETWEEN_PATTERN = /between 1 and 30/
const HTTPS_PATTERN = /https/
const SIGNATURE_PATTERN = /^sha256=[0-9a-f]{64}$/
const SIGNATURE_PREFIX_PATTERN = /^sha256=/
const HEX_64_PATTERN = /^[0-9a-f]{64}$/

const mocks = vi.hoisted(() => ({
  lockLiveIssuer: vi.fn(async (): Promise<string> => "live"),
  requireLiveIssuer: vi.fn(async () => undefined),
  resolveIssuerPolicy: vi.fn(async () => ({ supportConsentRequired: true })),
  transaction: vi.fn(
    async (fn: (client: unknown) => Promise<unknown>) =>
      await fn({ tag: "tx" }),
  ),
  insert: vi.fn(async (values: Record<string, unknown>) => ({
    ...values,
    createdAt: new Date(),
  })),
  claimDueCallbacks: vi.fn(),
  markCallbackDelivered: vi.fn(async () => undefined),
  reclaimCallback: vi.fn(async () => true),
  recordCallbackFailure: vi.fn(async () => undefined),
  listExpiredUnrecorded: vi.fn(),
  recordExpiry: vi.fn(),
  purgeFinished: vi.fn(async () => 0),
  findById: vi.fn(),
  pinnedPost: vi.fn(),
  checkSsrfSafety: vi.fn(),
  audit: vi.fn(async () => undefined),
  sweepBundles: vi.fn(async () => ({ tokensCleared: 0, purged: 0 })),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))
vi.mock("../src/connect-link/issuer-access", () => ({
  lockLiveIssuer: mocks.lockLiveIssuer,
  requireLiveIssuer: mocks.requireLiveIssuer,
  resolveIssuerPolicy: mocks.resolveIssuerPolicy,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  connectLinkRepository: {
    insert: mocks.insert,
    claimDueCallbacks: mocks.claimDueCallbacks,
    markCallbackDelivered: mocks.markCallbackDelivered,
    reclaimCallback: mocks.reclaimCallback,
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
vi.mock("../src/connect-link-bundle", () => ({
  connectLinkBundleService: { sweep: mocks.sweepBundles },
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
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.checkSsrfSafety.mockResolvedValue({
      unsafe: false,
      resolvedIps: ["203.0.113.10"],
    })
  })

  test("rejects a callback URL that resolves to a non-public address at creation", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({ unsafe: true })
    await expect(
      connectLinkService.create({
        workspaceId: "ws-1",
        provider: "tiktok",
        callbackUrl: "https://internal.example/hook",
        issuerTokenId: "tok-1",
      }),
    ).rejects.toThrow("public address")
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  test("answers a retryable 503, not a 400, when DNS could not answer", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({
      unsafe: true,
      reason: "lookupFailed",
    })
    await expect(
      connectLinkService.create({
        workspaceId: "ws-1",
        provider: "tiktok",
        callbackUrl: "https://flaky.example/hook",
        issuerTokenId: "tok-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 503 })
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  test("locks the issuers and writes the link in one transaction", async () => {
    await connectLinkService.create({
      workspaceId: "ws-1",
      provider: "instagram",
      issuerUserId: "u-1",
      issuerCredentialId: "oauth:client-1:u-1",
    })

    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(mocks.requireLiveIssuer).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        issuerUserId: "u-1",
        issuerTokenId: null,
        issuerCredentialId: "oauth:client-1:u-1",
      }),
      { tag: "tx" },
      { supportConsentRequired: true },
    )
    expect(mocks.resolveIssuerPolicy.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.transaction.mock.invocationCallOrder[0],
    )
    expect(mocks.insert).toHaveBeenCalledWith(expect.anything(), {
      tag: "tx",
    })
    expect(mocks.requireLiveIssuer.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.insert.mock.invocationCallOrder[0],
    )
  })

  test("writes nothing when the issuer is no longer live", async () => {
    mocks.requireLiveIssuer.mockRejectedValueOnce(new Error("issuer gone"))

    await expect(
      connectLinkService.create({
        workspaceId: "ws-1",
        provider: "instagram",
        issuerUserId: "u-1",
      }),
    ).rejects.toThrow("issuer gone")
    expect(mocks.insert).not.toHaveBeenCalled()
  })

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
  test("signature matches a fixed known answer (the format agencies verify)", async () => {
    // Independently computed: HMAC-SHA256("k", '1700000000.{"a":1}').
    expect(
      await signCallbackBody({
        secret: "k",
        timestamp: "1700000000",
        body: '{"a":1}',
      }),
    ).toBe(
      "sha256=1b6ad1bc9bf48c52ce01939866d5877c6cc4e87ddad27e16673cb8c4964394a3",
    )
  })
  test("backoff doubles and caps", () => {
    expect(callbackBackoffSeconds(1)).toBe(60)
    expect(callbackBackoffSeconds(2)).toBe(120)
    expect(callbackBackoffSeconds(7)).toBe(3840)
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
    expect(call.addresses).toEqual(["203.0.113.10"])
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
    // The failed lookup is infrastructure, not the agency's fault: no attempt burned.
    expect(totals.retried).toBe(0)
    expect(mocks.recordCallbackFailure).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: "bad" }),
    )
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
      error: "http_500",
    })
  })

  test.each([
    404, 410,
  ])("a %i answer gives up at once and records why", async (status) => {
    mocks.pinnedPost.mockResolvedValue({ status })
    const totals = await deliverDueConnectLinkCallbacks({})
    expect(totals.gaveUp).toBe(1)
    expect(totals.retried).toBe(0)
    expect(mocks.recordCallbackFailure).toHaveBeenCalledWith(
      expect.objectContaining({ giveUp: true, error: `http_${status}` }),
    )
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

  test("a row whose secret cannot be read is retried and the batch continues", async () => {
    const { encryptUtils } = await import("@chatbotx.io/encryption")
    vi.mocked(encryptUtils.decryptObject).mockRejectedValueOnce(
      new Error("bad ciphertext"),
    )
    mocks.claimDueCallbacks.mockResolvedValue([due, { ...due, id: "link-2" }])
    mocks.pinnedPost.mockResolvedValue({ status: 204 })
    const totals = await deliverDueConnectLinkCallbacks({})
    expect(totals.retried).toBe(1)
    expect(totals.gaveUp).toBe(0)
    expect(totals.delivered).toBe(1)
    expect(mocks.recordCallbackFailure).toHaveBeenCalledWith(
      expect.objectContaining({ id: "link-1", giveUp: false }),
    )
    expect(mocks.markCallbackDelivered).toHaveBeenCalledWith({ id: "link-2" })
  })

  test("re-claims each row with the value it was claimed with before posting", async () => {
    const claimedAt = new Date("2026-01-01T00:02:00.000Z")
    mocks.claimDueCallbacks.mockResolvedValue([
      { ...due, callbackNextAttemptAt: claimedAt },
    ])
    mocks.pinnedPost.mockResolvedValue({ status: 204 })
    await deliverDueConnectLinkCallbacks({})
    expect(mocks.reclaimCallback).toHaveBeenCalledWith({
      id: "link-1",
      expectedNextAttemptAt: claimedAt,
      leaseSeconds: 120,
    })
  })

  test("skips a row another scanner already took over: no POST, no attempt burned", async () => {
    mocks.reclaimCallback.mockResolvedValueOnce(false)
    const totals = await deliverDueConnectLinkCallbacks({})
    expect(mocks.pinnedPost).not.toHaveBeenCalled()
    expect(mocks.recordCallbackFailure).not.toHaveBeenCalled()
    expect(totals).toEqual({ delivered: 0, retried: 0, gaveUp: 0 })
  })

  test("an infrastructure error before sending neither burns an attempt nor gives up", async () => {
    mocks.reclaimCallback.mockRejectedValueOnce(new Error("db down"))
    const totals = await deliverDueConnectLinkCallbacks({})
    expect(mocks.pinnedPost).not.toHaveBeenCalled()
    expect(mocks.recordCallbackFailure).not.toHaveBeenCalled()
    expect(totals).toEqual({ delivered: 0, retried: 0, gaveUp: 0 })

    await deliverDueConnectLinkCallbacks({
      isBlocked: () => Promise.reject(new Error("redis down")),
    })
    expect(mocks.recordCallbackFailure).not.toHaveBeenCalled()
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

describe("sweepConnectLinks and standing links", () => {
  test("also clears and purges standing multi-channel links, counting them as purged", async () => {
    mocks.listExpiredUnrecorded.mockResolvedValue([])
    mocks.purgeFinished.mockResolvedValue(2)
    mocks.sweepBundles.mockResolvedValue({ tokensCleared: 4, purged: 3 })

    const result = await sweepConnectLinks()

    expect(mocks.sweepBundles).toHaveBeenCalledTimes(1)
    expect(result.purged).toBe(5)
  })
})

describe("connectLinkService.assertIssuerLive", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.lockLiveIssuer.mockResolvedValue("live")
    mocks.findById.mockResolvedValue({ ...baseLink, issuerUserId: "u-1" })
  })

  test("reads the link and locks its issuers on the caller's transaction, never on a second connection", async () => {
    const tx = { tag: "caller-tx" }

    await connectLinkService.assertIssuerLive({
      id: "link-1",
      tx: tx as never,
      policy: { supportConsentRequired: true },
    })

    expect(mocks.findById).toHaveBeenCalledWith({ id: "link-1" }, tx)
    expect(mocks.lockLiveIssuer).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", issuerUserId: "u-1" }),
      tx,
      { supportConsentRequired: true },
    )
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  test.each([
    [
      "the issuer is gone",
      () => mocks.lockLiveIssuer.mockResolvedValue("gone"),
    ],
    [
      "the issuer is no longer an admin",
      () => mocks.lockLiveIssuer.mockResolvedValue("notAdmin"),
    ],
    ["the link is gone", () => mocks.findById.mockResolvedValue(undefined)],
  ])("is unavailable when %s", async (_name, arrange) => {
    arrange()

    await expect(
      connectLinkService.assertIssuerLive({
        id: "link-1",
        tx: {} as never,
        policy: { supportConsentRequired: true },
      }),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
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
