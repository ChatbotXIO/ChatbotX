import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  countGatewayCalls,
  createFakeGateway,
  INBOX_ID,
  metaFailure,
  metaFaq,
  metaSkill,
  settings,
  TARGET,
  unknownOutcome,
  WORKSPACE_ID,
} from "./helpers/meta-business-agent"

type CacheEntry = { value: unknown; tags: string[] }

const mocks = vi.hoisted(() => ({
  findInbox: vi.fn(),
  findIntegration: vi.fn(),
  findConnector: vi.fn(),
  isCleanupOverdue: vi.fn(),
  enqueueCleanup: vi.fn(),
  cache: new Map<string, { value: unknown; tags: string[] }>(),
  lockChains: new Map<string, Promise<unknown>>(),
  lockedKeys: [] as string[],
  lockCalls: [] as { key: string; retryTimeoutInSeconds?: number }[],
  lockBusy: new Set<string>(),
  invalidateCacheByTags: vi.fn(),
  zadd: vi.fn(),
  expire: vi.fn(),
  zrem: vi.fn(),
  zrangebyscore: vi.fn(),
}))

class FakeLockAcquisitionError extends Error {
  readonly key: string

  constructor(key: string) {
    super("lock")
    this.key = key
  }
}

vi.mock("@chatbotx.io/redis", () => ({
  withCache: async (
    key: string,
    fn: () => Promise<unknown>,
    options?: { tags?: string[] },
  ) => {
    const hit = mocks.cache.get(key)
    if (hit) {
      return hit.value
    }
    const value = await fn()
    if (value !== null && value !== undefined) {
      mocks.cache.set(key, { value, tags: options?.tags ?? [] } as CacheEntry)
    }
    return value
  },
  invalidateCacheByTags: (tags: string[]) => {
    for (const [key, entry] of mocks.cache) {
      if (entry.tags.some((tag) => tags.includes(tag))) {
        mocks.cache.delete(key)
      }
    }
    return mocks.invalidateCacheByTags(tags)
  },
  distributedStore: {
    zadd: mocks.zadd,
    expire: mocks.expire,
    zrem: mocks.zrem,
    zrangebyscore: mocks.zrangebyscore,
  },
  distributedLock: {
    // Same-key callers run one after another, like the real lock.
    runExclusive: ({
      key,
      fn,
      retryTimeoutInSeconds,
    }: {
      key: string
      fn: () => Promise<unknown>
      retryTimeoutInSeconds?: number
    }) => {
      mocks.lockedKeys.push(key)
      mocks.lockCalls.push({ key, retryTimeoutInSeconds })
      if (mocks.lockBusy.has(key)) {
        return Promise.reject(new FakeLockAcquisitionError(key))
      }
      const previous = mocks.lockChains.get(key) ?? Promise.resolve()
      const run = previous.then(() => fn())
      mocks.lockChains.set(
        key,
        run.catch(() => undefined),
      )
      return run
    },
  },
  isLockAcquisitionError: (error: unknown, key?: string) =>
    error instanceof FakeLockAcquisitionError &&
    (key === undefined || error.key === key),
}))
vi.mock("../src/inbox/service", () => ({
  inboxService: { find: mocks.findInbox },
}))
vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspaceOrNull: mocks.findIntegration,
  },
}))
vi.mock("../src/external-agent-connector/service", () => ({
  externalAgentConnectorService: {
    getByInbox: mocks.findConnector,
    isCleanupOverdue: mocks.isCleanupOverdue,
  },
}))
vi.mock("../src/webshop/service", () => ({ webshopService: {} }))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueExternalAgentConnectorCleanup: mocks.enqueueCleanup,
}))
vi.mock("../src/platform/settings", () => ({}))

const { metaBusinessAgentService } = await import(
  "../src/meta-business-agent/service"
)
const { META_BUSINESS_AGENT_ERROR_CODES } = await import(
  "../src/meta-business-agent/errors"
)

const gateway = createFakeGateway()
const request = { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID, gateway }

const BUSINESS_INFO = {
  business_description: "Shop",
  return_policy: "30 days",
  contact_info: { email: "a@b.co", hours_of_operation: "9-5" },
}

const configureAgent = (overrides: Parameters<typeof settings>[0] = {}) => {
  gateway.getEligibility.mockResolvedValue({ is_eligible: true })
  gateway.getSettings.mockResolvedValue([settings(overrides)])
  gateway.getBusinessInfo.mockResolvedValue(BUSINESS_INFO)
  gateway.listFaqs.mockResolvedValue([metaFaq()])
  gateway.listSkills.mockResolvedValue([metaSkill()])
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.cache.clear()
  mocks.lockChains.clear()
  mocks.lockedKeys.length = 0
  mocks.lockCalls.length = 0
  mocks.lockBusy.clear()
  for (const fn of Object.values(gateway)) {
    fn.mockReset()
  }
  mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "whatsapp" })
  mocks.findIntegration.mockResolvedValue({
    id: TARGET.integrationId,
    phoneNumberId: TARGET.entityId,
    wabaId: TARGET.accountId,
    businessId: "",
    auth: { tokens: { accessToken: TARGET.accessToken } },
  })
  mocks.findConnector.mockResolvedValue(null)
  mocks.invalidateCacheByTags.mockResolvedValue(undefined)
  mocks.zrangebyscore.mockResolvedValue([])
  gateway.afterRolloutChanged.mockResolvedValue(undefined)
})

describe("getOverview", () => {
  test("a channel Meta's agent does not cover is notSupported without any Meta call", async () => {
    mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "telegram" })

    const overview = await metaBusinessAgentService.getOverview(request)

    expect(overview).toMatchObject({ status: "notSupported", checklist: null })
    expect(countGatewayCalls(gateway)).toBe(0)
  })

  test("every read other than get is not found on an unsupported channel", async () => {
    mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "telegram" })

    for (const read of [
      metaBusinessAgentService.getBusinessInfo,
      metaBusinessAgentService.listFaqs,
      metaBusinessAgentService.listInstructions,
      metaBusinessAgentService.getStoreConnection,
    ]) {
      await expect(read(request)).rejects.toMatchObject({ code: "notFound" })
    }
    expect(countGatewayCalls(gateway)).toBe(0)
  })

  test("an inbox that is not the workspace's is not found", async () => {
    mocks.findInbox.mockResolvedValue(null)

    await expect(
      metaBusinessAgentService.getOverview(request),
    ).rejects.toMatchObject({
      code: "notFound",
    })
  })

  test("not eligible stops after one call and carries Meta's reason", async () => {
    gateway.getEligibility.mockResolvedValue({
      is_eligible: false,
      ineligibility_reason: "Country not supported",
    })

    const overview = await metaBusinessAgentService.getOverview(request)

    expect(overview).toMatchObject({
      status: "unavailable",
      unavailableReason: "Country not supported",
      checklist: null,
    })
    expect(countGatewayCalls(gateway)).toBe(1)
  })

  test("terms of service not accepted is a status, not an error (2 calls)", async () => {
    gateway.getEligibility.mockResolvedValue({ is_eligible: true })
    gateway.getSettings.mockRejectedValue(
      metaFailure("termsRequired", { httpStatusCode: 403 }),
    )

    await expect(
      metaBusinessAgentService.getOverview(request),
    ).resolves.toMatchObject({
      status: "termsRequired",
    })
    expect(countGatewayCalls(gateway)).toBe(2)
  })

  test("a refused token is the noAccess status", async () => {
    gateway.getEligibility.mockRejectedValue(
      metaFailure("noAccess", { httpStatusCode: 401 }),
    )

    await expect(
      metaBusinessAgentService.getOverview(request),
    ).resolves.toMatchObject({
      status: "noAccess",
    })
  })

  test("no settings means notSetUp (2 calls, no checklist)", async () => {
    gateway.getEligibility.mockResolvedValue({ is_eligible: true })
    gateway.getSettings.mockResolvedValue([])

    await expect(
      metaBusinessAgentService.getOverview(request),
    ).resolves.toMatchObject({
      status: "notSetUp",
      checklist: null,
    })
    expect(countGatewayCalls(gateway)).toBe(2)
  })

  describe("a store connection stuck for the cleanup job (the UI reads only the overview)", () => {
    const stuckConnector = {
      id: "connector-1",
      status: "revoking",
      attemptRevision: 3,
      connectedAt: null,
      tokenPrefix: "cbx_agt_abcd",
      lastErrorCode: null,
    } as ExternalAgentConnectorModel

    test("an overdue row gets its cleanup queued on an overview load, and a cache hit does not queue it again", async () => {
      configureAgent()
      mocks.findConnector.mockResolvedValue(stuckConnector)
      mocks.isCleanupOverdue.mockReturnValue(true)

      await metaBusinessAgentService.getOverview(request)
      await metaBusinessAgentService.getOverview(request)

      expect(mocks.enqueueCleanup).toHaveBeenCalledExactlyOnceWith({
        connectorId: "connector-1",
        attemptRevision: 3,
      })
    })

    test("a row that is not overdue queues nothing", async () => {
      configureAgent()
      mocks.findConnector.mockResolvedValue(stuckConnector)
      mocks.isCleanupOverdue.mockReturnValue(false)

      await metaBusinessAgentService.getOverview(request)

      expect(mocks.enqueueCleanup).not.toHaveBeenCalled()
    })

    test("a failing queue never fails the overview", async () => {
      configureAgent()
      mocks.findConnector.mockResolvedValue(stuckConnector)
      mocks.isCleanupOverdue.mockReturnValue(true)
      mocks.enqueueCleanup.mockRejectedValue(new Error("redis down"))

      await expect(
        metaBusinessAgentService.getOverview(request),
      ).resolves.toMatchObject({ status: "live" })
    })
  })

  test("a configured number costs at most five Meta calls and returns the checklist", async () => {
    configureAgent({ rollout: { enabled: false } })
    mocks.findConnector.mockResolvedValue({
      status: "active",
      connectedAt: new Date(),
      tokenPrefix: "cbx_agt_abcd",
      lastErrorCode: null,
    } as ExternalAgentConnectorModel)

    const overview = await metaBusinessAgentService.getOverview(request)

    expect(overview.status).toBe("off")
    expect(overview.checklist).toEqual({
      businessInfo: { filledFields: 4 },
      faqs: { count: 1 },
      instructions: { active: 1, inReview: 0, blocked: 0 },
      storeConnection: { status: "connected" },
    })
    expect(countGatewayCalls(gateway)).toBeLessThanOrEqual(5)
  })

  test.each([
    [{ rollout: { enabled: true }, ai_audience: "EVERYONE" as const }, "live"],
    [
      { rollout: { enabled: true }, ai_audience: "ALLOWLISTED_ONLY" as const },
      "liveForTestNumbers",
    ],
  ])("an enabled agent is %j -> %s", async (overrides, status) => {
    configureAgent(overrides)

    await expect(
      metaBusinessAgentService.getOverview(request),
    ).resolves.toMatchObject({ status })
  })

  test("a Meta outage is a 502 and a rate limit a 429 with Retry-After; neither is cached", async () => {
    gateway.getEligibility.mockRejectedValueOnce(
      metaFailure("unavailable", { httpStatusCode: 503 }),
    )

    await expect(
      metaBusinessAgentService.getOverview(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
      httpStatusCode: 502,
    })

    gateway.getEligibility.mockRejectedValueOnce(
      metaFailure("rateLimited", { httpStatusCode: 429, retryAfterSeconds: 7 }),
    )
    await expect(
      metaBusinessAgentService.getOverview(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.rateLimited,
      httpStatusCode: 429,
      data: { retryAfterSeconds: 7 },
    })
    expect(mocks.cache.size).toBe(0)
  })

  test("a second read is served from the cache; a write drops it", async () => {
    configureAgent()
    await metaBusinessAgentService.getOverview(request)
    const callsAfterFirst = countGatewayCalls(gateway)

    await metaBusinessAgentService.getOverview(request)

    expect(countGatewayCalls(gateway)).toBe(callsAfterFirst)
    gateway.updateSettings.mockResolvedValue(settings())
    await metaBusinessAgentService.disable(request)
    expect(mocks.invalidateCacheByTags).toHaveBeenCalledWith([
      `meta-business-agent:${INBOX_ID}`,
    ])
  })

  test("five concurrent reads on a cold cache make one Meta sequence", async () => {
    configureAgent()

    const overviews = await Promise.all(
      Array.from({ length: 5 }, () =>
        metaBusinessAgentService.getOverview(request),
      ),
    )

    expect(overviews).toHaveLength(5)
    expect(gateway.getEligibility).toHaveBeenCalledTimes(1)
    expect(gateway.getSettings).toHaveBeenCalledTimes(1)
    expect(gateway.listFaqs).toHaveBeenCalledTimes(1)
  })

  test("a load that read Meta before enable's PUT cannot leave a stale `off` cached", async () => {
    configureAgent({ rollout: { enabled: false } })
    // The load reads settings (still off), then is held until after enable's PUT.
    let releaseStaleRead: () => void = () => undefined
    gateway.getSettings.mockImplementationOnce(async () => {
      const stale = [settings({ rollout: { enabled: false } })]
      await new Promise<void>((resolve) => {
        releaseStaleRead = resolve
      })
      return stale
    })
    const staleLoad = metaBusinessAgentService.getOverview(request)
    await vi.waitFor(() => expect(gateway.getSettings).toHaveBeenCalledTimes(1))

    gateway.updateSettings.mockResolvedValue(settings())
    gateway.getSettings.mockResolvedValue([
      settings({ rollout: { enabled: true } }),
    ])
    const enabling = metaBusinessAgentService.enable(request)
    await vi.waitFor(() => expect(gateway.updateSettings).toHaveBeenCalled())
    releaseStaleRead()
    await staleLoad
    await enabling

    await expect(
      metaBusinessAgentService.readDisablement(request),
    ).resolves.toBe("notDisabled")
    await expect(
      metaBusinessAgentService.getOverview(request),
    ).resolves.toMatchObject({ status: "live" })
  })

  test("when the load lock cannot be taken the cache is still invalidated, without it", async () => {
    gateway.updateSettings.mockResolvedValue(settings())
    configureAgent()
    mocks.lockBusy.add(`meta-business-agent:${INBOX_ID}:overview-load`)

    await expect(
      metaBusinessAgentService.enable(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.busy,
    })
    expect(mocks.invalidateCacheByTags).toHaveBeenCalledWith([
      `meta-business-agent:${INBOX_ID}`,
    ])
  })

  test("a load that cannot get its lock is busy", async () => {
    mocks.lockBusy.add(`meta-business-agent:${INBOX_ID}:overview-load`)

    await expect(
      metaBusinessAgentService.getOverview(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.busy,
    })
    expect(countGatewayCalls(gateway)).toBe(0)
  })
})

describe("rollout", () => {
  test("enable without an audience keeps the current one, runs the channel sync, then returns a fresh overview", async () => {
    gateway.updateSettings.mockResolvedValue(settings())
    configureAgent()

    const overview = await metaBusinessAgentService.enable(request)

    expect(gateway.updateSettings).toHaveBeenCalledTimes(1)
    expect(gateway.updateSettings).toHaveBeenCalledWith(TARGET, {
      rollout: { enabled: true },
    })
    expect(gateway.afterRolloutChanged).toHaveBeenCalledWith(TARGET)
    expect(overview.status).toBe("live")
    expect(mocks.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:rollout`,
    )
  })

  test("enable with an audience sets it, confirms it, then switches the rollout on, all under the settings lock", async () => {
    const order: string[] = []
    gateway.updateSettings.mockImplementation((_target, patch) => {
      order.push(JSON.stringify(patch))
      return Promise.resolve(settings())
    })
    gateway.getSettings.mockImplementation(() => {
      order.push("read")
      return Promise.resolve([settings({ ai_audience: "ALLOWLISTED_ONLY" })])
    })
    gateway.getEligibility.mockResolvedValue({ is_eligible: true })
    gateway.getBusinessInfo.mockResolvedValue(BUSINESS_INFO)
    gateway.listFaqs.mockResolvedValue([metaFaq()])
    gateway.listSkills.mockResolvedValue([metaSkill()])

    await metaBusinessAgentService.enable({
      ...request,
      audience: "testNumbersOnly",
    })

    expect(order.slice(0, 3)).toEqual([
      JSON.stringify({ ai_audience: "ALLOWLISTED_ONLY" }),
      "read",
      JSON.stringify({ rollout: { enabled: true } }),
    ])
  })

  test("enable never switches the rollout on when a successful write's answer and the re-read both show another audience", async () => {
    gateway.updateSettings.mockResolvedValue(
      settings({ ai_audience: "EVERYONE" }),
    )
    gateway.getSettings.mockResolvedValue([
      settings({ ai_audience: "EVERYONE" }),
    ])

    await expect(
      metaBusinessAgentService.enable({
        ...request,
        audience: "testNumbersOnly",
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentUnexpectedResponse" })

    expect(gateway.updateSettings).toHaveBeenCalledTimes(1)
    expect(gateway.updateSettings).not.toHaveBeenCalledWith(TARGET, {
      rollout: { enabled: true },
    })
  })

  test("enable goes on when a successful write's answer lacks the audience but the re-read shows it", async () => {
    gateway.updateSettings.mockResolvedValue(settings({ ai_audience: null }))
    gateway.getSettings.mockResolvedValue([
      settings({ ai_audience: "ALLOWLISTED_ONLY" }),
    ])
    gateway.getEligibility.mockResolvedValue({ is_eligible: true })
    gateway.getBusinessInfo.mockResolvedValue(BUSINESS_INFO)
    gateway.listFaqs.mockResolvedValue([metaFaq()])
    gateway.listSkills.mockResolvedValue([metaSkill()])

    await metaBusinessAgentService.enable({
      ...request,
      audience: "testNumbersOnly",
    })

    expect(gateway.updateSettings).toHaveBeenLastCalledWith(TARGET, {
      rollout: { enabled: true },
    })
  })

  test("enable skips the re-read when the write's own answer shows the audience", async () => {
    gateway.updateSettings.mockResolvedValue(
      settings({ ai_audience: "ALLOWLISTED_ONLY" }),
    )
    gateway.getSettings.mockResolvedValue([
      settings({ ai_audience: "ALLOWLISTED_ONLY" }),
    ])
    gateway.getEligibility.mockResolvedValue({ is_eligible: true })
    gateway.getBusinessInfo.mockResolvedValue(BUSINESS_INFO)
    gateway.listFaqs.mockResolvedValue([metaFaq()])
    gateway.listSkills.mockResolvedValue([metaSkill()])

    await metaBusinessAgentService.enable({
      ...request,
      audience: "testNumbersOnly",
    })

    expect(gateway.updateSettings).toHaveBeenCalledTimes(2)
  })

  test("enable never switches the rollout on when an unknown audience write reads back as another audience", async () => {
    gateway.updateSettings.mockRejectedValue(unknownOutcome())
    gateway.getSettings.mockResolvedValue([
      settings({ ai_audience: "EVERYONE" }),
    ])

    await expect(
      metaBusinessAgentService.enable({
        ...request,
        audience: "testNumbersOnly",
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })

    expect(gateway.updateSettings).toHaveBeenCalledTimes(1)
    expect(gateway.updateSettings).not.toHaveBeenCalledWith(TARGET, {
      rollout: { enabled: true },
    })
  })

  test("enable goes on when an unknown audience write reads back as the audience set", async () => {
    gateway.updateSettings
      .mockRejectedValueOnce(unknownOutcome())
      .mockResolvedValue(settings())
    gateway.getSettings.mockResolvedValue([
      settings({ ai_audience: "ALLOWLISTED_ONLY" }),
    ])
    gateway.getEligibility.mockResolvedValue({ is_eligible: true })
    gateway.getBusinessInfo.mockResolvedValue(BUSINESS_INFO)
    gateway.listFaqs.mockResolvedValue([metaFaq()])
    gateway.listSkills.mockResolvedValue([metaSkill()])

    await metaBusinessAgentService.enable({
      ...request,
      audience: "testNumbersOnly",
    })

    expect(gateway.updateSettings).toHaveBeenLastCalledWith(TARGET, {
      rollout: { enabled: true },
    })
  })

  test("a failing channel sync is logged and does not fail enable", async () => {
    gateway.updateSettings.mockResolvedValue(settings())
    gateway.afterRolloutChanged.mockRejectedValue(
      new Error("routing lookup down"),
    )
    configureAgent()

    await expect(
      metaBusinessAgentService.enable(request),
    ).resolves.toMatchObject({ status: "live" })
  })

  test("disable switches it off", async () => {
    gateway.updateSettings.mockResolvedValue(
      settings({ rollout: { enabled: false } }),
    )
    configureAgent({ rollout: { enabled: false } })

    const overview = await metaBusinessAgentService.disable(request)

    expect(gateway.updateSettings).toHaveBeenCalledWith(TARGET, {
      rollout: { enabled: false },
    })
    expect(overview.status).toBe("off")
  })

  test.each([
    [
      "terms of service",
      metaFailure("termsRequired", { httpStatusCode: 403 }),
      META_BUSINESS_AGENT_ERROR_CODES.termsRequired,
    ],
    [
      "a refused token",
      metaFailure("noAccess", { httpStatusCode: 401 }),
      META_BUSINESS_AGENT_ERROR_CODES.noAccess,
    ],
    [
      "no agent yet",
      metaFailure("notFound", { httpStatusCode: 404 }),
      META_BUSINESS_AGENT_ERROR_CODES.notSetUp,
    ],
    [
      "a payment requirement",
      metaFailure("paymentRequired", { httpStatusCode: 402 }),
      META_BUSINESS_AGENT_ERROR_CODES.paymentRequired,
    ],
    [
      "a routing setup requirement",
      metaFailure("routingSetupRequired"),
      META_BUSINESS_AGENT_ERROR_CODES.routingSetupRequired,
    ],
    [
      "a settings conflict (awaiting review)",
      metaFailure("conflict", { httpStatusCode: 409 }),
      META_BUSINESS_AGENT_ERROR_CODES.reviewRequired,
    ],
  ])("enable maps %s to its named error", async (_name, failure, code) => {
    gateway.updateSettings.mockRejectedValue(failure)
    gateway.getSettings.mockResolvedValue([settings()])

    await expect(
      metaBusinessAgentService.enable(request),
    ).rejects.toMatchObject({ code, httpStatusCode: 409 })
    expect(gateway.afterRolloutChanged).not.toHaveBeenCalled()
  })

  test.each([
    ["everyone", "everyone", "metaBusinessAgentPaymentRequired"],
    [
      "test numbers only",
      "testNumbersOnly",
      "metaBusinessAgentContentRejected",
    ],
  ] as const)("enable with %s: Meta's plain 400 reads as %s", async (_label, audience, code) => {
    gateway.updateSettings.mockRejectedValue(
      metaFailure("invalidRequest", { httpStatusCode: 400, detail: "pay up" }),
    )
    gateway.getSettings.mockResolvedValue([settings()])

    await expect(
      metaBusinessAgentService.enable({ ...request, audience }),
    ).rejects.toMatchObject({ code })
  })

  test.each([
    ["EVERYONE", "metaBusinessAgentPaymentRequired"],
    ["ALLOWLISTED_ONLY", "metaBusinessAgentContentRejected"],
  ] as const)("enable keeping the current audience (%s): the 400 reads as %s", async (current, code) => {
    gateway.updateSettings.mockRejectedValue(
      metaFailure("invalidRequest", { httpStatusCode: 400 }),
    )
    gateway.getSettings.mockResolvedValue([settings({ ai_audience: current })])

    await expect(
      metaBusinessAgentService.enable(request),
    ).rejects.toMatchObject({ code })
  })

  test("the payment error keeps Meta's sanitised detail", async () => {
    gateway.updateSettings.mockRejectedValue(
      metaFailure("invalidRequest", {
        httpStatusCode: 400,
        detail: "Add billing",
      }),
    )

    await expect(
      metaBusinessAgentService.enable({ ...request, audience: "everyone" }),
    ).rejects.toMatchObject({
      code: "metaBusinessAgentPaymentRequired",
      message: expect.stringContaining("Add billing"),
    })
  })

  test("a 422 on enabling for everyone keeps its own meaning", async () => {
    gateway.updateSettings.mockRejectedValue(
      metaFailure("invalidRequest", { httpStatusCode: 422 }),
    )

    await expect(
      metaBusinessAgentService.enable({ ...request, audience: "everyone" }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentContentRejected" })
  })

  test("disable never reads a 400 as a payment problem", async () => {
    gateway.updateSettings.mockRejectedValue(
      metaFailure("invalidRequest", { httpStatusCode: 400 }),
    )

    await expect(
      metaBusinessAgentService.disable(request),
    ).rejects.toMatchObject({ code: "metaBusinessAgentContentRejected" })
  })

  test("a rollout that cannot get its lock is busy with Retry-After 2", async () => {
    mocks.lockBusy.add(`meta-business-agent:${INBOX_ID}:rollout`)

    await expect(
      metaBusinessAgentService.disable(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.busy,
      data: { retryAfterSeconds: 2 },
    })
    expect(gateway.updateSettings).not.toHaveBeenCalled()
  })

  test("setup onboards the number and returns the overview", async () => {
    gateway.onboardAgent.mockResolvedValue({ agent_id: "agent-1" })
    configureAgent({ rollout: { enabled: false } })

    await expect(
      metaBusinessAgentService.setup(request),
    ).resolves.toMatchObject({ status: "off" })
    expect(gateway.onboardAgent).toHaveBeenCalledWith(TARGET)
  })
})

describe("readDisablement", () => {
  test("disabled for an agent that exists and is off", async () => {
    configureAgent({ rollout: { enabled: false } })

    await expect(
      metaBusinessAgentService.readDisablement(request),
    ).resolves.toBe("disabled")
  })

  test.each([
    ["on for everyone", () => configureAgent()],
    [
      "not set up",
      () => {
        gateway.getEligibility.mockResolvedValue({ is_eligible: true })
        gateway.getSettings.mockResolvedValue([])
      },
    ],
  ])("notDisabled when %s", async (_name, arrange) => {
    arrange()

    await expect(
      metaBusinessAgentService.readDisablement(request),
    ).resolves.toBe("notDisabled")
  })

  test.each([
    [
      "a Meta error",
      () =>
        gateway.getEligibility.mockRejectedValue(
          metaFailure("unavailable", { httpStatusCode: 503 }),
        ),
    ],
    [
      "no access (401/403: the answer says nothing about the agent)",
      () =>
        gateway.getEligibility.mockRejectedValue(
          metaFailure("noAccess", { httpStatusCode: 403 }),
        ),
    ],
    [
      "terms not accepted",
      () =>
        gateway.getEligibility.mockRejectedValue(
          metaFailure("termsRequired", { httpStatusCode: 403 }),
        ),
    ],
  ])("unknown on %s, never a guess", async (_name, arrange) => {
    arrange()

    await expect(
      metaBusinessAgentService.readDisablement(request),
    ).resolves.toBe("unknown")
  })

  test("reads through the status cache: a hit makes no Meta call, a miss does", async () => {
    configureAgent({ rollout: { enabled: false } })
    await metaBusinessAgentService.readDisablement(request)
    const callsAfterMiss = countGatewayCalls(gateway)
    expect(callsAfterMiss).toBeGreaterThan(0)

    await metaBusinessAgentService.readDisablement(request)

    expect(countGatewayCalls(gateway)).toBe(callsAfterMiss)
  })
})

describe("readLiveness", () => {
  test("live only while the agent answers everyone", async () => {
    configureAgent()
    await expect(metaBusinessAgentService.readLiveness(request)).resolves.toBe(
      "live",
    )
  })

  test("notLive when the agent is off, so an unknown owner is never inferred", async () => {
    configureAgent({ rollout: { enabled: false } })
    await expect(metaBusinessAgentService.readLiveness(request)).resolves.toBe(
      "notLive",
    )
  })

  test.each([
    [
      "not set up",
      () => {
        gateway.getEligibility.mockResolvedValue({ is_eligible: true })
        gateway.getSettings.mockResolvedValue([])
      },
    ],
    [
      "not eligible",
      () =>
        gateway.getEligibility.mockResolvedValue({
          is_eligible: false,
          ineligibility_reason: "country",
        }),
    ],
  ])("notLive when the number is %s (a positive answer about the agent)", async (_name, arrange) => {
    arrange()

    await expect(metaBusinessAgentService.readLiveness(request)).resolves.toBe(
      "notLive",
    )
  })

  test("notLive for a channel the agent does not cover", async () => {
    mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "telegram" })

    await expect(metaBusinessAgentService.readLiveness(request)).resolves.toBe(
      "notLive",
    )
    expect(countGatewayCalls(gateway)).toBe(0)
  })

  test.each([
    ["no access (401/403)", metaFailure("noAccess", { httpStatusCode: 403 })],
    [
      "terms not accepted",
      metaFailure("termsRequired", { httpStatusCode: 403 }),
    ],
  ])("%s is unknown, not notLive: an access blip is never a definite 'not AI'", async (_name, failure) => {
    gateway.getEligibility.mockRejectedValue(failure)

    await expect(metaBusinessAgentService.readLiveness(request)).resolves.toBe(
      "unknown",
    )
  })

  test("a Meta error is unknown, told apart from notLive, never a guess", async () => {
    gateway.getEligibility.mockRejectedValue(
      metaFailure("unavailable", { httpStatusCode: 503 }),
    )
    await expect(metaBusinessAgentService.readLiveness(request)).resolves.toBe(
      "unknown",
    )
  })
})

describe("hot-path status reads", () => {
  const LOAD_LOCK = `meta-business-agent:${INBOX_ID}:overview-load`
  const failingMeta = () =>
    gateway.getEligibility.mockRejectedValue(
      metaFailure("unavailable", { httpStatusCode: 503 }),
    )

  describe("readDisablement (per customer message)", () => {
    test("a failing Meta costs one failure per 30 s, not one per message: the failure is remembered as unknown", async () => {
      failingMeta()

      await expect(
        metaBusinessAgentService.readDisablement(request),
      ).resolves.toBe("unknown")
      await expect(
        metaBusinessAgentService.readDisablement(request),
      ).resolves.toBe("unknown")

      expect(countGatewayCalls(gateway)).toBe(1)
    })

    test("a write drops the remembered failure (same tag), so the next read asks Meta again", async () => {
      failingMeta()
      await metaBusinessAgentService.readDisablement(request)
      const { invalidateCacheByTags } = await import("@chatbotx.io/redis")

      await invalidateCacheByTags([`meta-business-agent:${INBOX_ID}`])
      gateway.getEligibility.mockReset()
      configureAgent({ rollout: { enabled: false } })

      await expect(
        metaBusinessAgentService.readDisablement(request),
      ).resolves.toBe("disabled")
    })

    test("an invalidation queued on the load lock while the load fails leaves no marker: the real status is visible afterwards", async () => {
      let failLoad: (error: Error) => void = () => undefined
      gateway.getEligibility.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            failLoad = reject
          }),
      )
      const read = metaBusinessAgentService.readDisablement(request)
      await vi.waitFor(() => expect(gateway.getEligibility).toHaveBeenCalled())
      // A disable's invalidation queues on the same lock behind the load.
      const { invalidateOverview } = await import(
        "../src/meta-business-agent/runtime"
      )
      const invalidated = invalidateOverview(INBOX_ID)
      failLoad(metaFailure("unavailable", { httpStatusCode: 503 }))
      await read
      await invalidated

      gateway.getEligibility.mockReset()
      configureAgent({ rollout: { enabled: false } })
      await expect(
        metaBusinessAgentService.readDisablement(request),
      ).resolves.toBe("disabled")
    })

    test("two concurrent reads on a cache miss are single-flight: both see the real status with exactly one load (the waiter reads the cached answer)", async () => {
      configureAgent({ rollout: { enabled: false } })

      const results = await Promise.all([
        metaBusinessAgentService.readDisablement(request),
        metaBusinessAgentService.readDisablement(request),
      ])

      expect(results).toEqual(["disabled", "disabled"])
      expect(gateway.getEligibility).toHaveBeenCalledTimes(1)
      const lockCall = mocks.lockCalls.find((call) => call.key === LOAD_LOCK)
      expect(lockCall?.retryTimeoutInSeconds).toBe(5)
    })

    test("a lock that stays busy past the bounded wait is unknown, nothing stored", async () => {
      mocks.lockBusy.add(LOAD_LOCK)

      await expect(
        metaBusinessAgentService.readDisablement(request),
      ).resolves.toBe("unknown")

      expect(countGatewayCalls(gateway)).toBe(0)
      expect(mocks.cache.size).toBe(0)
    })
  })

  describe("readLiveness (once per thread start)", () => {
    test("a failed load is unknown and remembered like the per-message read: no second Meta call within the window, then the real answer after a write", async () => {
      failingMeta()
      await expect(
        metaBusinessAgentService.readLiveness(request),
      ).resolves.toBe("unknown")
      await expect(
        metaBusinessAgentService.readLiveness(request),
      ).resolves.toBe("unknown")
      expect(countGatewayCalls(gateway)).toBe(1)

      const { invalidateCacheByTags } = await import("@chatbotx.io/redis")
      await invalidateCacheByTags([`meta-business-agent:${INBOX_ID}`])
      gateway.getEligibility.mockReset()
      configureAgent()
      await expect(
        metaBusinessAgentService.readLiveness(request),
      ).resolves.toBe("live")
    })

    test("honours the failure marker the per-message check left", async () => {
      failingMeta()
      await metaBusinessAgentService.readDisablement(request)
      gateway.getEligibility.mockReset()
      configureAgent()

      await expect(
        metaBusinessAgentService.readLiveness(request),
      ).resolves.toBe("unknown")
      expect(countGatewayCalls(gateway)).toBe(0)
    })

    test("callers queued on the load lock behind a failed load read its marker: one Meta call for the whole burst", async () => {
      failingMeta()

      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          metaBusinessAgentService.readLiveness(request),
        ),
      )

      expect(results.every((result) => result === "unknown")).toBe(true)
      expect(gateway.getEligibility).toHaveBeenCalledTimes(1)
    })

    test("callers on a cold cache resolve the target once: the lookup runs inside the lock, after the cache was read again", async () => {
      configureAgent()
      mocks.findInbox.mockClear()
      mocks.findIntegration.mockClear()

      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          metaBusinessAgentService.readLiveness(request),
        ),
      )

      expect(results.every((result) => result === "live")).toBe(true)
      expect(mocks.findInbox).toHaveBeenCalledTimes(1)
      expect(mocks.findIntegration).toHaveBeenCalledTimes(1)
      expect(gateway.getEligibility).toHaveBeenCalledTimes(1)
    })

    test("a failing target lookup is remembered like a failing load: the burst costs one lookup and reads unknown", async () => {
      mocks.findInbox.mockRejectedValue(new Error("db down"))

      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          metaBusinessAgentService.readLiveness(request),
        ),
      )

      expect(results.every((result) => result === "unknown")).toBe(true)
      expect(mocks.findInbox).toHaveBeenCalledTimes(1)
    })

    test("waits (bounded) for a load in flight on the lock instead of failing fast", async () => {
      configureAgent()

      await metaBusinessAgentService.readLiveness(request)

      const lockCall = mocks.lockCalls.find((call) => call.key === LOAD_LOCK)
      expect(lockCall?.retryTimeoutInSeconds).toBe(5)
    })

    test("a cached status is answered without the lock or Meta", async () => {
      configureAgent()
      await metaBusinessAgentService.readLiveness(request)
      mocks.lockedKeys.length = 0
      const calls = countGatewayCalls(gateway)

      await expect(
        metaBusinessAgentService.readLiveness(request),
      ).resolves.toBe("live")

      expect(mocks.lockedKeys).toHaveLength(0)
      expect(countGatewayCalls(gateway)).toBe(calls)
    })

    test("a cached status costs no inbox or integration query (the keys depend on the inbox id only)", async () => {
      configureAgent()
      await metaBusinessAgentService.readLiveness(request)
      mocks.findInbox.mockClear()
      mocks.findIntegration.mockClear()

      await metaBusinessAgentService.readLiveness(request)
      await metaBusinessAgentService.readDisablement(request)

      expect(mocks.findInbox).not.toHaveBeenCalled()
      expect(mocks.findIntegration).not.toHaveBeenCalled()
    })

    test("a remembered failure costs no inbox or integration query either", async () => {
      failingMeta()
      await metaBusinessAgentService.readDisablement(request)
      mocks.findInbox.mockClear()
      mocks.findIntegration.mockClear()

      await metaBusinessAgentService.readDisablement(request)

      expect(mocks.findInbox).not.toHaveBeenCalled()
      expect(mocks.findIntegration).not.toHaveBeenCalled()
    })
  })

  describe("the hot path loads the status only", () => {
    test("a miss costs the eligibility and settings calls and nothing else", async () => {
      configureAgent({ rollout: { enabled: false } })

      await metaBusinessAgentService.readDisablement(request)

      expect(gateway.getEligibility).toHaveBeenCalledTimes(1)
      expect(gateway.getSettings).toHaveBeenCalledTimes(1)
      expect(gateway.listFaqs).not.toHaveBeenCalled()
      expect(gateway.listSkills).not.toHaveBeenCalled()
      expect(gateway.getBusinessInfo).not.toHaveBeenCalled()
      expect(mocks.findConnector).not.toHaveBeenCalled()
      expect(mocks.enqueueCleanup).not.toHaveBeenCalled()
      expect(countGatewayCalls(gateway)).toBe(2)
    })

    test("a failing knowledge endpoint does not affect the status", async () => {
      configureAgent({ rollout: { enabled: false } })
      gateway.listFaqs.mockRejectedValue(
        metaFailure("unavailable", { httpStatusCode: 503 }),
      )

      await expect(
        metaBusinessAgentService.readDisablement(request),
      ).resolves.toBe("disabled")
      await expect(
        metaBusinessAgentService.readLiveness(request),
      ).resolves.toBe("notLive")
    })

    test("a write's invalidation drops the cached status", async () => {
      configureAgent({ rollout: { enabled: false } })
      await metaBusinessAgentService.readDisablement(request)
      expect(mocks.cache.has(`meta-business-agent:status:${INBOX_ID}`)).toBe(
        true,
      )

      const { invalidateOverview } = await import(
        "../src/meta-business-agent/runtime"
      )
      await invalidateOverview(INBOX_ID)

      expect(mocks.cache.has(`meta-business-agent:status:${INBOX_ID}`)).toBe(
        false,
      )
    })
  })

  test("the UI/API read still fails loudly and waits for the lock (unchanged)", async () => {
    failingMeta()
    await metaBusinessAgentService.readDisablement(request)
    mocks.cache.clear()

    await expect(
      metaBusinessAgentService.getOverview(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    })
  })
})

describe("business info", () => {
  const stored = BUSINESS_INFO

  test("reads, merges the patch into the current value and puts the whole object", async () => {
    gateway.getBusinessInfo.mockResolvedValue(stored)
    gateway.putBusinessInfo.mockImplementation(async (_target, info) => info)

    const result = await metaBusinessAgentService.updateBusinessInfo(request, {
      returnPolicy: null,
      address: "Main St",
    })

    expect(gateway.putBusinessInfo).toHaveBeenCalledWith(TARGET, {
      business_description: "Shop",
      payment_method: "",
      delivery_and_shipping: "",
      return_policy: "",
      purchase_info: "",
      contact_info: {
        email: "a@b.co",
        hours_of_operation: "9-5",
        address: "Main St",
      },
    })
    expect(gateway.deleteBusinessInfo).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      description: "Shop",
      returnPolicy: null,
      address: "Main St",
    })
    expect(mocks.invalidateCacheByTags).toHaveBeenCalled()
  })

  test("clearing a top-level field sends it as an empty string, without a reset", async () => {
    gateway.getBusinessInfo.mockResolvedValue(stored)
    gateway.putBusinessInfo.mockImplementation(async (_target, info) => info)

    const result = await metaBusinessAgentService.updateBusinessInfo(request, {
      description: null,
    })

    expect(gateway.putBusinessInfo).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({ business_description: "" }),
    )
    expect(gateway.deleteBusinessInfo).not.toHaveBeenCalled()
    expect(result.description).toBeNull()
  })

  describe("clearing a contact field", () => {
    const clearEmail = () =>
      metaBusinessAgentService.updateBusinessInfo(request, { email: null })
    const callOrder: string[] = []

    beforeEach(() => {
      callOrder.length = 0
      gateway.getBusinessInfo.mockResolvedValue(stored)
      gateway.deleteBusinessInfo.mockImplementation(() => {
        callOrder.push("delete")
        return Promise.resolve()
      })
      gateway.putBusinessInfo.mockImplementation((_target, info) => {
        callOrder.push("put")
        return Promise.resolve(info)
      })
    })

    test("validates with a PUT, resets, then writes the same accepted body back", async () => {
      const result = await clearEmail()

      expect(callOrder).toEqual(["put", "delete", "put"])
      const [validated, writtenBack] = gateway.putBusinessInfo.mock.calls
      expect(writtenBack?.[1]).toEqual(validated?.[1])
      expect(validated?.[1]).toEqual(
        expect.objectContaining({
          business_description: "Shop",
          return_policy: "30 days",
          contact_info: { email: "", hours_of_operation: "9-5", address: "" },
        }),
      )
      expect(result).toMatchObject({ email: null, openingHours: "9-5" })
    })

    test("content Meta rejects on the validating PUT means nothing is reset", async () => {
      gateway.putBusinessInfo.mockRejectedValue(metaFailure("contentRejected"))

      await expect(clearEmail()).rejects.toMatchObject({
        code: META_BUSINESS_AGENT_ERROR_CODES.contentRejected,
      })
      expect(gateway.deleteBusinessInfo).not.toHaveBeenCalled()
    })

    test("a refused reset leaves Meta untouched and surfaces the plain failure", async () => {
      gateway.deleteBusinessInfo.mockRejectedValue(
        metaFailure("contentRejected"),
      )

      await expect(clearEmail()).rejects.toMatchObject({
        code: META_BUSINESS_AGENT_ERROR_CODES.contentRejected,
      })
      expect(gateway.putBusinessInfo).toHaveBeenCalledTimes(1)
    })

    test("a write-back that fails twice is reported as a reset, never as success", async () => {
      gateway.putBusinessInfo
        .mockImplementationOnce((_target, info) => Promise.resolve(info))
        .mockRejectedValue(metaFailure("unavailable", { outcomeUnknown: true }))

      await expect(clearEmail()).rejects.toMatchObject({
        code: META_BUSINESS_AGENT_ERROR_CODES.businessInfoReset,
      })
      // 1 validating PUT + the write-back and its single retry.
      expect(gateway.putBusinessInfo).toHaveBeenCalledTimes(3)
    })

    test("a 409 on the write-back is retried, and twice is not re-merged against the emptied state", async () => {
      gateway.putBusinessInfo
        .mockImplementationOnce((_target, info) => Promise.resolve(info))
        .mockRejectedValue(metaFailure("conflict", { httpStatusCode: 409 }))
      gateway.getBusinessInfo
        .mockResolvedValueOnce(stored)
        .mockResolvedValue({})

      await expect(clearEmail()).rejects.toMatchObject({
        code: META_BUSINESS_AGENT_ERROR_CODES.businessInfoReset,
      })
      // The outer conflict retry must not run: one read, one reset.
      expect(gateway.getBusinessInfo).toHaveBeenCalledTimes(1)
      expect(gateway.deleteBusinessInfo).toHaveBeenCalledTimes(1)
    })

    test("a write-back Meta rejects is not retried", async () => {
      gateway.putBusinessInfo
        .mockImplementationOnce((_target, info) => Promise.resolve(info))
        .mockRejectedValue(metaFailure("contentRejected"))

      await expect(clearEmail()).rejects.toMatchObject({
        code: META_BUSINESS_AGENT_ERROR_CODES.businessInfoReset,
      })
      expect(gateway.putBusinessInfo).toHaveBeenCalledTimes(2)
    })

    test("a write-back that succeeds on the retry is the result", async () => {
      gateway.putBusinessInfo
        .mockImplementationOnce((_target, info) => Promise.resolve(info))
        .mockRejectedValueOnce(
          metaFailure("unavailable", { outcomeUnknown: true }),
        )
        .mockImplementation((_target, info) => Promise.resolve(info))

      await expect(clearEmail()).resolves.toMatchObject({ email: null })
    })
  })

  test("clearing a contact field that is already empty does not reset", async () => {
    gateway.getBusinessInfo.mockResolvedValue(stored)
    gateway.putBusinessInfo.mockImplementation(async (_target, info) => info)

    await metaBusinessAgentService.updateBusinessInfo(request, {
      address: null,
    })

    expect(gateway.deleteBusinessInfo).not.toHaveBeenCalled()
  })

  test("a 409 re-reads and re-applies the original patch once", async () => {
    const fresh = { ...stored, business_description: "Changed elsewhere" }
    gateway.getBusinessInfo
      .mockResolvedValueOnce(stored)
      .mockResolvedValueOnce(fresh)
    gateway.putBusinessInfo
      .mockRejectedValueOnce(metaFailure("conflict", { httpStatusCode: 409 }))
      .mockImplementation(async (_target, info) => info)

    await metaBusinessAgentService.updateBusinessInfo(request, {
      address: "Main St",
    })

    expect(gateway.putBusinessInfo).toHaveBeenCalledTimes(2)
    expect(gateway.putBusinessInfo).toHaveBeenLastCalledWith(
      TARGET,
      expect.objectContaining({
        business_description: "Changed elsewhere",
        contact_info: expect.objectContaining({ address: "Main St" }),
      }),
    )
  })

  test("a second 409 is reported as a conflict", async () => {
    gateway.getBusinessInfo.mockResolvedValue(stored)
    gateway.putBusinessInfo.mockRejectedValue(
      metaFailure("conflict", { httpStatusCode: 409 }),
    )

    await expect(
      metaBusinessAgentService.updateBusinessInfo(request, { address: "x" }),
    ).rejects.toMatchObject({ code: "conflict", httpStatusCode: 409 })
    expect(gateway.putBusinessInfo).toHaveBeenCalledTimes(2)
  })

  test("content Meta rejects is a 422 with a sanitized, capped detail and no raw body", async () => {
    gateway.getBusinessInfo.mockResolvedValue(stored)
    gateway.putBusinessInfo.mockRejectedValue(
      metaFailure("contentRejected", {
        detail: `Bad text Bearer abc.def-ghi ${"x".repeat(500)}`,
      }),
    )

    const error = await metaBusinessAgentService
      .updateBusinessInfo(request, { address: "x" })
      .catch((caught: unknown) => caught as Error & { httpStatusCode: number })

    expect(error).toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.contentRejected,
      httpStatusCode: 422,
    })
    expect(error.message).not.toContain("abc.def-ghi")
    expect(error.message.length).toBeLessThanOrEqual(
      300 + "Meta rejected this content: ".length,
    )
  })

  test("a lock that cannot be taken is busy and nothing is sent", async () => {
    mocks.lockBusy.add(`meta-business-agent:${INBOX_ID}:knowledge`)

    await expect(
      metaBusinessAgentService.updateBusinessInfo(request, { address: "x" }),
    ).rejects.toMatchObject({ code: META_BUSINESS_AGENT_ERROR_CODES.busy })
    expect(countGatewayCalls(gateway)).toBe(0)
  })
})

describe("FAQs", () => {
  const input = { question: "When do you open?", answer: "At nine." }

  test("create sends once and returns the FAQ", async () => {
    gateway.listFaqs.mockResolvedValue([])
    gateway.createFaq.mockResolvedValue(metaFaq({ id: "faq-9" }))

    await expect(
      metaBusinessAgentService.createFaq(request, input),
    ).resolves.toEqual({
      id: "faq-9",
      ...input,
    })
  })

  test.each([
    [
      "no match is a 502 (Meta did not apply it)",
      [],
      META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    ],
    [
      "several matches cannot be told apart (409)",
      [metaFaq({ id: "a" }), metaFaq({ id: "b" })],
      META_BUSINESS_AGENT_ERROR_CODES.outcomeUnknown,
    ],
  ])("an unknown-outcome create with %s, and is never sent again", async (_name, listed, code) => {
    gateway.createFaq.mockRejectedValue(unknownOutcome())
    gateway.listFaqs.mockResolvedValueOnce([]).mockResolvedValue(listed)

    await expect(
      metaBusinessAgentService.createFaq(request, input),
    ).rejects.toMatchObject({ code })
    expect(gateway.createFaq).toHaveBeenCalledTimes(1)
  })

  test("an unknown-outcome create with exactly one match is a success without a second send", async () => {
    gateway.createFaq.mockRejectedValue(unknownOutcome())
    gateway.listFaqs
      .mockResolvedValueOnce([])
      .mockResolvedValue([
        metaFaq({ id: "faq-7" }),
        metaFaq({ id: "x", question: "Other?" }),
      ])

    await expect(
      metaBusinessAgentService.createFaq(request, input),
    ).resolves.toMatchObject({ id: "faq-7" })
    expect(gateway.createFaq).toHaveBeenCalledTimes(1)
  })

  test("a failure that is not an unknown outcome is not reconciled", async () => {
    gateway.listFaqs.mockResolvedValue([])
    gateway.createFaq.mockRejectedValue(metaFailure("contentRejected"))

    await expect(
      metaBusinessAgentService.createFaq(request, input),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.contentRejected,
    })
    expect(gateway.listFaqs).toHaveBeenCalledTimes(1)
  })

  test("an identical FAQ already on the number is returned without a create (a retry after a lost answer never duplicates)", async () => {
    gateway.listFaqs.mockResolvedValue([metaFaq({ id: "faq-7" })])

    await expect(
      metaBusinessAgentService.createFaq(request, input),
    ).resolves.toMatchObject({ id: "faq-7" })
    expect(gateway.createFaq).not.toHaveBeenCalled()
  })

  test("an ambiguous result stays outcome unknown on a retry: several identical FAQs are never collapsed onto an arbitrary one", async () => {
    gateway.listFaqs.mockResolvedValue([
      metaFaq({ id: "faq-7" }),
      metaFaq({ id: "faq-8" }),
    ])

    await expect(
      metaBusinessAgentService.createFaq(request, input),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.outcomeUnknown,
    })
    expect(gateway.createFaq).not.toHaveBeenCalled()
  })

  test("a create whose answer and reconciling list both fail is outcome unknown (409), and the retry finds the applied FAQ instead of posting again", async () => {
    gateway.listFaqs
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(
        metaFailure("unavailable", { httpStatusCode: 503 }),
      )
    gateway.createFaq.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.createFaq(request, input),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.outcomeUnknown,
    })

    gateway.listFaqs.mockResolvedValue([metaFaq({ id: "faq-7" })])
    await expect(
      metaBusinessAgentService.createFaq(request, input),
    ).resolves.toMatchObject({ id: "faq-7" })
    expect(gateway.createFaq).toHaveBeenCalledTimes(1)
  })

  test("an unknown-outcome FAQ update is never reconciled with a FAQ that already existed under another id", async () => {
    const before = [
      metaFaq({ id: "faq-a", question: "Old?", answer: "Old." }),
      metaFaq({ id: "faq-b", question: "New?", answer: "New." }),
    ]
    gateway.listFaqs.mockResolvedValue(before)
    gateway.updateFaq.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateFaq(request, "faq-a", {
        question: "New?",
        answer: "New.",
      }),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    })
  })

  test("an unknown-outcome FAQ update is accepted when the target changed in place, or was re-created under a new id", async () => {
    gateway.listFaqs
      .mockResolvedValueOnce([metaFaq({ id: "faq-a" })])
      .mockResolvedValue([
        metaFaq({ id: "faq-a", question: "New?", answer: "New." }),
      ])
    gateway.updateFaq.mockRejectedValue(unknownOutcome())
    await expect(
      metaBusinessAgentService.updateFaq(request, "faq-a", {
        question: "New?",
        answer: "New.",
      }),
    ).resolves.toMatchObject({ id: "faq-a" })

    gateway.listFaqs
      .mockResolvedValueOnce([metaFaq({ id: "faq-a" })])
      .mockResolvedValue([
        metaFaq({ id: "faq-new", question: "New?", answer: "New." }),
      ])
    await expect(
      metaBusinessAgentService.updateFaq(request, "faq-a", {
        question: "New?",
        answer: "New.",
      }),
    ).resolves.toMatchObject({ id: "faq-new" })
  })

  test("an unknown-outcome FAQ update matches both question and answer", async () => {
    gateway.listFaqs
      .mockResolvedValueOnce([metaFaq()])
      .mockResolvedValue([metaFaq({ id: "faq-1" })])
    gateway.updateFaq.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateFaq(request, "faq-1", {
        answer: "At ten.",
      }),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    })
  })

  test("update merges the patch over the current FAQ and returns the id Meta answers with", async () => {
    gateway.listFaqs.mockResolvedValue([metaFaq()])
    gateway.updateFaq.mockResolvedValue(
      metaFaq({ id: "faq-new", answer: "At ten." }),
    )

    const result = await metaBusinessAgentService.updateFaq(request, "faq-1", {
      answer: "At ten.",
    })

    expect(gateway.updateFaq).toHaveBeenCalledWith(TARGET, "faq-1", {
      question: "When do you open?",
      answer: "At ten.",
    })
    expect(result.id).toBe("faq-new")
  })

  test("update of an FAQ that is not there is not found and sends nothing", async () => {
    gateway.listFaqs.mockResolvedValue([])

    await expect(
      metaBusinessAgentService.updateFaq(request, "gone", { answer: "x" }),
    ).rejects.toMatchObject({
      code: "notFound",
    })
    expect(gateway.updateFaq).not.toHaveBeenCalled()
  })

  test("delete treats 404 as success and reports other failures", async () => {
    gateway.deleteFaq.mockRejectedValueOnce(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )
    await expect(
      metaBusinessAgentService.deleteFaq(request, "faq-1"),
    ).resolves.toBeUndefined()

    gateway.deleteFaq.mockRejectedValueOnce(
      metaFailure("unavailable", { httpStatusCode: 503 }),
    )
    await expect(
      metaBusinessAgentService.deleteFaq(request, "faq-1"),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    })
  })
})

describe("instructions", () => {
  const input = {
    name: "Hướng dẫn đổi trả",
    whenToUse: "A customer wants to return an item",
    instructions: "Ask for the order number.",
  }

  test("create normalises the name to Meta's slug and sends it as a skill", async () => {
    gateway.listSkills.mockResolvedValue([])
    gateway.createSkill.mockResolvedValue(
      metaSkill({ title: "huong-dan-doi-tra", status: "pending_review" }),
    )

    const result = await metaBusinessAgentService.createInstruction(
      request,
      input,
    )

    expect(gateway.createSkill).toHaveBeenCalledWith(TARGET, {
      title: "huong-dan-doi-tra",
      description: input.whenToUse,
      skill: input.instructions,
    })
    expect(result).toMatchObject({
      name: "huong-dan-doi-tra",
      reviewStatus: "inReview",
    })
  })

  test("create avoids a name already used on the number", async () => {
    gateway.listSkills.mockResolvedValue([
      metaSkill({ title: "huong-dan-doi-tra" }),
    ])
    gateway.createSkill.mockResolvedValue(
      metaSkill({ title: "huong-dan-doi-tra-2" }),
    )

    await metaBusinessAgentService.createInstruction(request, input)

    expect(gateway.createSkill).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({ title: "huong-dan-doi-tra-2" }),
    )
  })

  test("an unknown-outcome create is matched by name, when-to-use and instructions and not sent again", async () => {
    gateway.listSkills.mockResolvedValueOnce([]).mockResolvedValueOnce([
      metaSkill({
        id: "skill-9",
        title: "huong-dan-doi-tra",
        description: input.whenToUse,
        skill: input.instructions,
      }),
    ])
    gateway.createSkill.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.createInstruction(request, input),
    ).resolves.toMatchObject({
      id: "skill-9",
    })
    expect(gateway.createSkill).toHaveBeenCalledTimes(1)
  })

  test("an identical instruction already on the number is returned: no create and no renamed copy", async () => {
    gateway.listSkills.mockResolvedValue([
      metaSkill({
        id: "skill-9",
        title: "huong-dan-doi-tra",
        description: input.whenToUse,
        skill: input.instructions,
      }),
    ])

    await expect(
      metaBusinessAgentService.createInstruction(request, input),
    ).resolves.toMatchObject({ id: "skill-9", name: "huong-dan-doi-tra" })
    expect(gateway.createSkill).not.toHaveBeenCalled()
  })

  test("an ambiguous result stays outcome unknown on a retry: several matching instructions across slug variants are never collapsed", async () => {
    const matching = (id: string, title: string) =>
      metaSkill({
        id,
        title,
        description: input.whenToUse,
        skill: input.instructions,
      })
    gateway.listSkills.mockResolvedValue([
      matching("skill-9", "huong-dan-doi-tra"),
      matching("skill-10", "huong-dan-doi-tra-2"),
    ])

    await expect(
      metaBusinessAgentService.createInstruction(request, input),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.outcomeUnknown,
    })
    expect(gateway.createSkill).not.toHaveBeenCalled()
  })

  test("the same name with a different description or text is a new instruction under the next free name", async () => {
    gateway.listSkills.mockResolvedValue([
      metaSkill({
        title: "huong-dan-doi-tra",
        description: "Something else",
        skill: input.instructions,
      }),
    ])
    gateway.createSkill.mockResolvedValue(
      metaSkill({ title: "huong-dan-doi-tra-2" }),
    )

    await metaBusinessAgentService.createInstruction(request, input)

    expect(gateway.createSkill).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({ title: "huong-dan-doi-tra-2" }),
    )
  })

  test("a description-only update with an unknown outcome is not reported as applied while the description is unchanged", async () => {
    gateway.listSkills.mockResolvedValue([
      metaSkill({ id: "skill-1", title: "refunds" }),
    ])
    gateway.updateSkill.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateInstruction(request, "skill-1", {
        whenToUse: "A brand new trigger",
      }),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    })
  })

  test("a description-only update with an unknown outcome is applied once the list shows the new description", async () => {
    gateway.listSkills
      .mockResolvedValueOnce([metaSkill({ id: "skill-1", title: "refunds" })])
      .mockResolvedValue([
        metaSkill({
          id: "skill-1",
          title: "refunds",
          description: "A brand new trigger",
        }),
      ])
    gateway.updateSkill.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateInstruction(request, "skill-1", {
        whenToUse: "A brand new trigger",
      }),
    ).resolves.toMatchObject({ whenToUse: "A brand new trigger" })
    expect(gateway.updateSkill).toHaveBeenCalledTimes(1)
  })

  test("a create whose reconciling list fails is outcome unknown (409)", async () => {
    gateway.listSkills
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(
        metaFailure("unavailable", { httpStatusCode: 503 }),
      )
    gateway.createSkill.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.createInstruction(request, input),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.outcomeUnknown,
    })
    expect(gateway.createSkill).toHaveBeenCalledTimes(1)
  })

  test("a retried create finds the renamed copy a lost attempt already made (returns-2), not a third one", async () => {
    gateway.listSkills.mockResolvedValue([
      metaSkill({ id: "skill-1", title: "returns", description: "Other" }),
      metaSkill({
        id: "skill-2",
        title: "returns-2",
        description: input.whenToUse,
        skill: input.instructions,
      }),
    ])

    await expect(
      metaBusinessAgentService.createInstruction(request, {
        ...input,
        name: "Returns",
      }),
    ).resolves.toMatchObject({ id: "skill-2", name: "returns-2" })
    expect(gateway.createSkill).not.toHaveBeenCalled()
  })

  test("an unknown-outcome instruction update is never reconciled with another instruction that already had the content", async () => {
    gateway.listSkills.mockResolvedValue([
      metaSkill({ id: "skill-1", title: "refunds" }),
      metaSkill({
        id: "skill-2",
        title: "refunds-b",
        description: "A brand new trigger",
      }),
    ])
    gateway.updateSkill.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateInstruction(request, "skill-1", {
        name: "refunds-b",
        whenToUse: "A brand new trigger",
      }),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    })
  })

  test("an unknown-outcome create with no match is a 502 and is not retried", async () => {
    gateway.listSkills.mockResolvedValue([])
    gateway.createSkill.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.createInstruction(request, input),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    })
    expect(gateway.createSkill).toHaveBeenCalledTimes(1)
  })

  test("update renames within the others' names (its own is not a collision) and returns Meta's id", async () => {
    gateway.listSkills.mockResolvedValue([
      metaSkill({ id: "skill-1", title: "refunds" }),
      metaSkill({ id: "skill-2", title: "shipping" }),
    ])
    gateway.updateSkill.mockResolvedValue(
      metaSkill({ id: "skill-1b", title: "refunds" }),
    )

    const result = await metaBusinessAgentService.updateInstruction(
      request,
      "skill-1",
      {
        name: "Refunds",
      },
    )

    expect(gateway.updateSkill).toHaveBeenCalledWith(TARGET, "skill-1", {
      title: "refunds",
      description: "When the customer asks about an order",
      skill: "Ask for the order number first.",
    })
    expect(result.id).toBe("skill-1b")
  })

  test("delete treats 404 as success", async () => {
    gateway.deleteSkill.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )

    await expect(
      metaBusinessAgentService.deleteInstruction(request, "skill-1"),
    ).resolves.toBeUndefined()
  })
})

describe("sendTestMessage", () => {
  const reply = {
    message_id: "m-1",
    agent_response: "We open at nine.",
    conversation_id: "conv-1",
    quick_replies: ["Thanks"],
  }
  const spendBudget = vi.fn()

  beforeEach(() => {
    spendBudget.mockReset().mockResolvedValue(undefined)
  })

  test.each([
    ["not the workspace's", null, "whatsapp"],
    ["on a channel the agent does not cover", { id: INBOX_ID }, "telegram"],
  ])("an inbox %s is not found and spends no budget", async (_name, inbox, channel) => {
    mocks.findInbox.mockResolvedValue(inbox && { ...inbox, channel })

    await expect(
      metaBusinessAgentService.sendTestMessage(
        { ...request, message: "hi" },
        spendBudget,
      ),
    ).rejects.toMatchObject({ code: "notFound" })

    expect(spendBudget).not.toHaveBeenCalled()
    expect(gateway.sendTestMessage).not.toHaveBeenCalled()
  })

  test("the budget is spent once the inbox is known and before Meta is called; a refusal sends nothing", async () => {
    gateway.sendTestMessage.mockResolvedValue(reply)
    const order: string[] = []
    spendBudget.mockImplementation(() => {
      order.push("budget")
      return Promise.reject(new Error("limited"))
    })

    await expect(
      metaBusinessAgentService.sendTestMessage(
        { ...request, message: "hi" },
        spendBudget,
      ),
    ).rejects.toThrow("limited")

    expect(mocks.findInbox).toHaveBeenCalledTimes(1)
    expect(gateway.sendTestMessage).not.toHaveBeenCalled()
    expect(order).toEqual(["budget"])
  })

  test("sends one turn, continues a chat by its id and maps the reply", async () => {
    gateway.sendTestMessage.mockResolvedValue(reply)

    const result = await metaBusinessAgentService.sendTestMessage(
      {
        ...request,
        message: "When do you open?",
        conversationId: "conv-0",
      },
      spendBudget,
    )

    expect(gateway.sendTestMessage).toHaveBeenCalledWith(TARGET, {
      message: "When do you open?",
      conversationId: "conv-0",
    })
    expect(result).toMatchObject({
      reply: "We open at nine.",
      conversationId: "conv-1",
      quickReplies: ["Thanks"],
    })
    expect(mocks.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:test:conv-0`,
    )
  })

  test("a new chat locks on `new`; a busy chat is 409 and sends nothing", async () => {
    gateway.sendTestMessage.mockResolvedValue(reply)
    await metaBusinessAgentService.sendTestMessage(
      { ...request, message: "hi" },
      spendBudget,
    )
    expect(mocks.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:test:new`,
    )

    gateway.sendTestMessage.mockClear()
    mocks.lockBusy.add(`meta-business-agent:${INBOX_ID}:test:conv-1`)
    await expect(
      metaBusinessAgentService.sendTestMessage(
        { ...request, message: "hi", conversationId: "conv-1" },
        spendBudget,
      ),
    ).rejects.toMatchObject({ code: META_BUSINESS_AGENT_ERROR_CODES.busy })
    expect(gateway.sendTestMessage).not.toHaveBeenCalled()
  })

  test("a failure is reported once and never retried", async () => {
    gateway.sendTestMessage.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.sendTestMessage(
        { ...request, message: "hi" },
        spendBudget,
      ),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    })
    expect(gateway.sendTestMessage).toHaveBeenCalledTimes(1)
  })
})
