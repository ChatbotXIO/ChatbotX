import { beforeEach, describe, expect, test, vi } from "vitest"
import type { TestNumber } from "../src/meta-business-agent/audience"
import {
  createFakeGateway,
  INBOX_ID,
  TARGET,
  WORKSPACE_ID,
} from "./helpers/meta-business-agent"

const mocks = vi.hoisted(() => ({
  requireTarget: vi.fn(),
  readTakeCapability: vi.fn(),
  findInbox: vi.fn(),
  runLocked: vi.fn(),
}))

const cache = vi.hoisted(() => ({ store: new Map<string, unknown>() }))

vi.mock("@chatbotx.io/redis", () => ({
  // Like the real helper: a hit returns the stored value, a miss runs the loader and stores a non-null result.
  withCache: async (key: string, loader: () => Promise<unknown>) => {
    if (cache.store.has(key)) {
      return cache.store.get(key)
    }
    const value = await loader()
    if (value !== null) {
      cache.store.set(key, value)
    }
    return value
  },
}))
vi.mock("../src/meta-business-agent/runtime", () => ({
  requireTarget: mocks.requireTarget,
  callMeta: (_operation: string, fn: () => Promise<unknown>) => fn(),
  allowlistCacheKey: (inboxId: string) => `allowlist:${inboxId}`,
  allowlistFailureCacheKey: (inboxId: string) => `allowlist-failed:${inboxId}`,
  overviewCacheOptions: () => ({}),
  peekCache: (key: string) => Promise.resolve(cache.store.get(key) ?? null),
  META_BUSINESS_AGENT_LOCKS: {
    overviewLoad: () => ({ name: "overview" }),
    allowlistLoad: () => ({ name: "allowlist" }),
  },
  runLocked: mocks.runLocked,
}))
vi.mock("../src/meta-business-agent/adapters", () => ({
  META_BUSINESS_AGENT_ADAPTERS: {
    whatsapp: {
      resolveConsumerIdentities: (identity: {
        sourceId: string
        sourceUserId: string | null
      }) => ({
        phoneE164: identity.sourceUserId ? null : `+${identity.sourceId}`,
        bsuid: identity.sourceUserId,
        igUsername: null,
      }),
      readTakeCapability: mocks.readTakeCapability,
    },
  },
}))
vi.mock("../src/inbox/service", () => ({
  inboxService: { find: mocks.findInbox },
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const eligibility = await import("../src/meta-business-agent/test-eligibility")
const monitoring = await import("../src/meta-business-agent/reply-monitoring")

const phone = (value: string): TestNumber => ({
  id: `p-${value}`,
  phoneNumber: value,
  bsuid: null,
})
const bsuid = (value: string): TestNumber => ({
  id: `b-${value}`,
  phoneNumber: null,
  bsuid: value,
})
const withPhone = { phoneE164: "+84901234567", bsuid: null, igUsername: null }
const withBsuid = { phoneE164: null, bsuid: "VN.abc", igUsername: null }
const withBoth = {
  phoneE164: "+84901234567",
  bsuid: "VN.abc",
  igUsername: null,
}

describe("resolveTestEligibility", () => {
  const resolve = (
    identities: typeof withPhone,
    testNumbers: TestNumber[] | null,
  ) => eligibility.resolveTestEligibility({ identities, testNumbers })

  test("a list that could not be read is unknown", () => {
    expect(resolve(withPhone, null)).toBe("unknown")
  })

  test("a phone entry that matches is eligible, with or without the plus sign", () => {
    expect(resolve(withPhone, [phone("+84901234567")])).toBe("eligible")
    expect(resolve(withPhone, [phone("84901234567")])).toBe("eligible")
  })

  test("a BSUID entry that matches is eligible", () => {
    expect(resolve(withBsuid, [bsuid("VN.abc")])).toBe("eligible")
  })

  test("a match among other entries is eligible even when some entries cannot be compared", () => {
    expect(resolve(withPhone, [bsuid("VN.zzz"), phone("+84901234567")])).toBe(
      "eligible",
    )
  })

  test("no match with every entry comparable is excluded", () => {
    expect(resolve(withBoth, [phone("+84111111111"), bsuid("VN.other")])).toBe(
      "excluded",
    )
    expect(resolve(withPhone, [phone("+84111111111")])).toBe("excluded")
  })

  test("an empty list excludes everybody", () => {
    expect(resolve(withPhone, [])).toBe("excluded")
    expect(resolve(withBsuid, [])).toBe("excluded")
  })

  test("a contact without the identity kind of some entry is unknown, not excluded", () => {
    // The customer has a phone only; a BSUID entry could be them.
    expect(resolve(withPhone, [phone("+84111111111"), bsuid("VN.x")])).toBe(
      "unknown",
    )
    // The customer has a BSUID only; a phone entry could be them.
    expect(resolve(withBsuid, [phone("+84111111111")])).toBe("unknown")
  })

  test("an entry that names neither kind makes the list incomparable", () => {
    expect(
      resolve(withPhone, [{ id: "x", phoneNumber: null, bsuid: null }]),
    ).toBe("unknown")
  })

  test("the BSUID is compared exactly, the phone by its digits", () => {
    expect(resolve(withBsuid, [bsuid("vn.abc")])).toBe("excluded")
    expect(resolve(withPhone, [phone("+84 90 123 4567")])).toBe("eligible")
  })
})

describe("loadTestEligibility", () => {
  const request = {
    workspaceId: WORKSPACE_ID,
    inboxId: INBOX_ID,
    gateway: createFakeGateway(),
  }
  const customer = (sourceId: string, sourceUserId: string | null = null) => ({
    sourceId,
    sourceUserId,
    sourceUsername: null,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    cache.store.clear()
    mocks.requireTarget.mockResolvedValue(TARGET)
    mocks.runLocked.mockImplementation(
      (_lock: unknown, fn: () => Promise<unknown>) => fn(),
    )
  })

  describe("when the overview-load lock is busy", () => {
    const busy = async () => {
      const { metaBusinessAgentBusyException } = await import(
        "../src/meta-business-agent/errors"
      )
      mocks.runLocked.mockRejectedValue(metaBusinessAgentBusyException())
    }

    test("a cold cache under contention never makes its own Meta call: arming reads unknown, the job retries", async () => {
      await busy()
      await expect(
        eligibility.loadTestEligibility(request, customer("84901234567")),
      ).resolves.toBe("unknown")
      await expect(
        eligibility.loadTestEligibilityOrThrow(
          request,
          customer("84901234567"),
        ),
      ).rejects.toMatchObject({ code: "metaBusinessAgentBusy" })
      expect(request.gateway.listAllowlist).not.toHaveBeenCalled()
      // Contention is not a failed read: nothing is remembered.
      expect(cache.store.size).toBe(0)
    })

    test("a cache filled by whoever held the lock is used without a Meta call", async () => {
      await busy()
      cache.store.set(`allowlist:${INBOX_ID}`, [
        { id: "a-1", phoneNumber: "+84111111111", bsuid: null },
      ])
      await expect(
        eligibility.loadTestEligibility(request, customer("84901234567")),
      ).resolves.toBe("excluded")
      expect(request.gateway.listAllowlist).not.toHaveBeenCalled()
    })

    test("another lock failure is not treated as contention", async () => {
      mocks.runLocked.mockRejectedValue(new Error("redis down"))
      await expect(
        eligibility.loadTestEligibilityOrThrow(
          request,
          customer("84901234567"),
        ),
      ).rejects.toThrow("redis down")
      expect(request.gateway.listAllowlist).not.toHaveBeenCalled()
    })
  })

  test("a failed read is remembered: the next customers are unknown without another Meta call", async () => {
    request.gateway.listAllowlist.mockRejectedValue(new Error("Meta down"))
    for (let message = 0; message < 3; message += 1) {
      await expect(
        eligibility.loadTestEligibility(request, customer("84901234567")),
      ).resolves.toBe("unknown")
    }
    expect(request.gateway.listAllowlist).toHaveBeenCalledTimes(1)
  })

  test("customers queued behind a failed load find its marker inside the lock and make no Meta call of their own", async () => {
    let lockTail: Promise<unknown> = Promise.resolve()
    mocks.runLocked.mockImplementation(
      (_lock: unknown, fn: () => Promise<unknown>) => {
        const run = lockTail.then(fn)
        lockTail = run.catch(() => undefined)
        return run
      },
    )
    request.gateway.listAllowlist.mockRejectedValue(new Error("Meta down"))

    const verdicts = await Promise.all(
      ["84901234567", "84902222222", "84903333333"].map((phone) =>
        eligibility.loadTestEligibility(request, customer(phone)),
      ),
    )

    expect(verdicts).toEqual(["unknown", "unknown", "unknown"])
    expect(request.gateway.listAllowlist).toHaveBeenCalledTimes(1)
  })

  test("the watch job ignores the failure marker and reads again", async () => {
    cache.store.set(`allowlist-failed:${INBOX_ID}`, true)
    request.gateway.listAllowlist.mockResolvedValue([
      { id: "a-1", consumer_phone_number: "+84111111111" },
    ])
    await expect(
      eligibility.loadTestEligibilityOrThrow(request, customer("84901234567")),
    ).resolves.toBe("excluded")
  })

  test("the test list loads under its own lock, not the overview one", async () => {
    request.gateway.listAllowlist.mockResolvedValue([])
    await eligibility.loadTestEligibility(request, customer("84901234567"))
    expect(mocks.runLocked).toHaveBeenCalledWith(
      expect.objectContaining({ name: "allowlist" }),
      expect.any(Function),
    )
  })

  test("reads the list once and compares the contact with it", async () => {
    request.gateway.listAllowlist.mockResolvedValue([
      { id: "a-1", consumer_phone_number: "+84111111111" },
    ])
    await expect(
      eligibility.loadTestEligibility(request, customer("84901234567")),
    ).resolves.toBe("excluded")
    expect(request.gateway.listAllowlist).toHaveBeenCalledTimes(1)
  })

  test("repeated standby messages of eligible and unknown customers make no further Meta call inside the cache window", async () => {
    request.gateway.listAllowlist.mockResolvedValue([
      { id: "a-1", consumer_phone_number: "+84111111111" },
      { id: "a-2", consumer_bsuid: "VN.tester" },
    ])
    for (let message = 0; message < 5; message += 1) {
      // A tester (eligible) and a phone-only customer (unknown: a BSUID entry exists).
      await expect(
        eligibility.loadTestEligibility(request, customer("84111111111")),
      ).resolves.toBe("eligible")
      await expect(
        eligibility.loadTestEligibility(request, customer("84902222222")),
      ).resolves.toBe("unknown")
    }
    expect(request.gateway.listAllowlist).toHaveBeenCalledTimes(1)
  })

  test("an unreadable list is unknown for arming, is not cached, and is read again once the failure marker is gone", async () => {
    request.gateway.listAllowlist
      .mockRejectedValueOnce(new Error("Meta down"))
      .mockResolvedValueOnce([])
    await expect(
      eligibility.loadTestEligibility(request, customer("84901234567")),
    ).resolves.toBe("unknown")
    cache.store.delete(`allowlist-failed:${INBOX_ID}`)
    await expect(
      eligibility.loadTestEligibility(request, customer("84901234567")),
    ).resolves.toBe("excluded")
  })

  test("the job's loader throws on an unreadable list instead of reporting unknown", async () => {
    request.gateway.listAllowlist.mockRejectedValue(new Error("Meta down"))
    await expect(
      eligibility.loadTestEligibilityOrThrow(request, customer("84901234567")),
    ).rejects.toThrow("Meta down")
  })

  test("the job's loader reports a compared result, including unknown", async () => {
    request.gateway.listAllowlist.mockResolvedValue([
      { id: "a-1", consumer_bsuid: "VN.tester" },
    ])
    await expect(
      eligibility.loadTestEligibilityOrThrow(request, customer("84901234567")),
    ).resolves.toBe("unknown")
  })

  test("an empty list is cached too (everybody is excluded without another call)", async () => {
    request.gateway.listAllowlist.mockResolvedValue([])
    await eligibility.loadTestEligibility(request, customer("84901234567"))
    await eligibility.loadTestEligibility(request, customer("84902222222"))
    expect(request.gateway.listAllowlist).toHaveBeenCalledTimes(1)
  })
})

describe("resolveReplyMonitoring", () => {
  const NOW = new Date("2026-12-01T12:00:00.000Z")
  const DAY = 86_400_000
  const resolve = (isStandbyGranted: boolean, standbySeenAt: Date | null) =>
    monitoring.resolveReplyMonitoring({
      isStandbyGranted,
      standbySeenAt,
      now: NOW,
    })

  test("available only with the grant and standby traffic within 30 days", () => {
    expect(resolve(true, new Date(NOW.getTime() - 29 * DAY))).toBe("available")
  })

  test.each([
    ["no grant", false, new Date(NOW.getTime() - DAY)],
    [
      "granted but nothing seen for 30 days",
      true,
      new Date(NOW.getTime() - 30 * DAY),
    ],
    ["granted but never seen", true, null],
  ] as const)("%s is unavailable", (_name, granted, seenAt) => {
    expect(resolve(granted, seenAt)).toBe("unavailable")
  })

  test("readReplyMonitoring reads the stored grant and the inbox's traffic stamp", async () => {
    mocks.requireTarget.mockResolvedValue(TARGET)
    mocks.readTakeCapability.mockResolvedValue({ isStandbyGranted: true })
    mocks.findInbox.mockResolvedValue({
      threadControlSeenAt: new Date(NOW.getTime() - DAY),
    })
    await expect(
      monitoring.readReplyMonitoring(
        { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID },
        NOW,
      ),
    ).resolves.toBe("available")
    expect(mocks.findInbox).toHaveBeenCalledWith({
      where: { id: INBOX_ID, workspaceId: WORKSPACE_ID },
    })
  })

  test("a number whose roles were never read has no grant", async () => {
    mocks.requireTarget.mockResolvedValue(TARGET)
    mocks.readTakeCapability.mockResolvedValue(null)
    mocks.findInbox.mockResolvedValue({ threadControlSeenAt: NOW })
    await expect(
      monitoring.readReplyMonitoring(
        { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID },
        NOW,
      ),
    ).resolves.toBe("unavailable")
  })
})
