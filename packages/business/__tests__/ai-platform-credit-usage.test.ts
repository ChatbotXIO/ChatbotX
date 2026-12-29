import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const transactionClient = {}
vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (fn: (tx: object) => unknown) => fn(transactionClient) },
}))
const chargeRepository = {
  begin: vi.fn(),
  settle: vi.fn(),
  fail: vi.fn(),
  saveEvidence: vi.fn(),
  findByCallId: vi.fn(),
  listExpiredPending: vi.fn(),
  failExpired: vi.fn(),
  renew: vi.fn(),
  recordBusinessOutcome: vi.fn(),
}
const redisEval = vi.fn()
const userQuotaRepository = {
  getAiCredits: vi.fn(),
}
const platformAiUsageRepository = {
  listForTenant: vi.fn(),
  summarizeForTenant: vi.fn(),
  deleteBefore: vi.fn(),
}
const userRepository = { findIdByEmail: vi.fn(), listEmails: vi.fn() }
const workspaceRepository = { listNames: vi.fn() }
vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAiChargeRepository: chargeRepository,
  PLATFORM_AI_USAGE_PAGE_MAX: 500,
  platformAiCredentialRepository: {},
  platformAiUsageRepository,
  userQuotaRepository,
  userRepository,
  workspaceRepository,
}))

const userQuotaService = { invalidate: vi.fn() }
vi.mock("../src/user-quota/service", () => ({ userQuotaService }))
vi.mock("../src/enterprise/tenant/service", () => ({ tenantService: {} }))
vi.mock("../src/workspace/service", () => ({ workspaceService: {} }))
vi.mock("@chatbotx.io/encryption", () => ({ encryptUtils: {} }))
vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: async () => ({ eval: redisEval }) },
  invalidateCacheByTags: vi.fn(),
  withCache: vi.fn(),
}))
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
vi.mock("../src/logger", () => ({ logger }))

const { aiPlatformCreditService } = await import(
  "../src/ai-platform/credit-service"
)
const { aiPlatformUsageService } = await import(
  "../src/ai-platform/usage-service"
)
const { AiPlatformError } = await import("../src/ai-platform/types")
type Billing = import("../src/ai-platform/types").PlatformAiBilling

const billing = (overrides: Partial<Billing> = {}): Billing => ({
  workspaceId: "ws-1",
  ownerId: "a",
  tenantId: "1",
  provider: "openai",
  markupBps: 3000,
  free: false,
  keyOwnerId: null,
  modelEntries: [],
  defaultModels: {},
  catalog: { openai: {}, gemini: {}, deepseek: {}, claude: {} },
  models: [
    {
      model: "gpt-mini",
      pricing: {
        type: "token",
        inputMicroUsdPer1M: 2_000_000,
        outputMicroUsdPer1M: 8_000_000,
      },
    },
  ],
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe("assertCanStart", () => {
  test.each([
    ["0.000"],
    ["-0.500"],
  ])("refuses with creditsExhausted when remaining is %s", async (remaining) => {
    userQuotaRepository.getAiCredits.mockResolvedValue({
      limit: "10.000",
      used: "10.000",
      remaining,
    })

    const refusal = aiPlatformCreditService.assertCanStart(billing())

    await expect(refusal).rejects.toBeInstanceOf(AiPlatformError)
    await expect(refusal).rejects.toMatchObject({ reason: "creditsExhausted" })
  })

  test("refuses an owner without a UserQuota row (no credits)", async () => {
    userQuotaRepository.getAiCredits.mockResolvedValue(undefined)

    await expect(
      aiPlatformCreditService.assertCanStart(billing()),
    ).rejects.toMatchObject({ reason: "creditsExhausted" })
  })

  test("lets a run start with any credit left", async () => {
    userQuotaRepository.getAiCredits.mockResolvedValue({
      limit: "10.000",
      used: "9.999",
      remaining: "0.001",
    })

    await expect(
      aiPlatformCreditService.assertCanStart(billing()),
    ).resolves.toBeUndefined()
  })

  test("never refuses (nor reads credits for) a free grant", async () => {
    await aiPlatformCreditService.assertCanStart(billing({ free: true }))

    expect(userQuotaRepository.getAiCredits).not.toHaveBeenCalled()
  })
})

describe("usage service", () => {
  test("listForScope reads the scope's tenant only and adds email and workspace name", async () => {
    platformAiUsageRepository.listForTenant.mockResolvedValue({
      rows: [
        {
          day: "2026-12-17",
          tenantId: "7",
          ownerId: "a",
          workspaceId: "ws-1",
          provider: "openai",
          model: "gpt-mini",
          calls: 3,
          inputTokens: 10,
          outputTokens: 20,
          audioDurationMs: 2125,
          costMicroUsd: 5,
          creditsCharged: "0.007",
        },
      ],
      nextCursor: undefined,
    })
    userRepository.listEmails.mockResolvedValue([{ id: "a", email: "a@x.io" }])
    workspaceRepository.listNames.mockResolvedValue([])

    const page = await aiPlatformUsageService.listForScope({
      scope: { kind: "reseller", userId: "x", tenantId: "7" },
      from: "2026-12-01",
      to: "2026-12-31",
    })

    expect(platformAiUsageRepository.listForTenant).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "7" }),
    )
    expect(page.rows[0]).toMatchObject({
      ownerEmail: "a@x.io",
      workspaceName: null,
      audioDurationMs: 2125,
      creditsCharged: "0.007",
    })
  })

  test("the reseller can filter by their own root email while all usage stays tenant-scoped", async () => {
    const query = {
      scope: { kind: "reseller", userId: "x", tenantId: "7" } as const,
      from: "2026-12-01",
      to: "2026-12-31",
      ownerEmail: " Me@X.io ",
    }
    userRepository.findIdByEmail.mockImplementation(
      async ({ tenantId, id, email }) =>
        tenantId === "1" && id === "x" && email === "me@x.io"
          ? { id }
          : undefined,
    )
    platformAiUsageRepository.listForTenant.mockResolvedValue({ rows: [] })
    userRepository.listEmails.mockResolvedValue([])
    workspaceRepository.listNames.mockResolvedValue([])
    await aiPlatformUsageService.listForScope(query)
    await aiPlatformUsageService.summarizeForScope(query)
    const scoped = expect.objectContaining({ tenantId: "7", ownerId: "x" })
    expect(platformAiUsageRepository.listForTenant).toHaveBeenCalledWith(scoped)
    expect(platformAiUsageRepository.summarizeForTenant).toHaveBeenCalledWith(
      scoped,
    )
    expect(userRepository.findIdByEmail).toHaveBeenNthCalledWith(1, {
      tenantId: "7",
      email: "me@x.io",
    })
    expect(userRepository.findIdByEmail).toHaveBeenNthCalledWith(2, {
      tenantId: "1",
      id: "x",
      email: "me@x.io",
    })
  })

  test("an owner email unknown in the tenant returns no rows without reading Daily", async () => {
    userRepository.findIdByEmail.mockResolvedValue(undefined)

    const page = await aiPlatformUsageService.listForScope({
      scope: { kind: "platform" },
      from: "2026-12-01",
      to: "2026-12-31",
      ownerEmail: " Nobody@X.io ",
    })

    expect(userRepository.findIdByEmail).toHaveBeenCalledWith({
      tenantId: "1",
      email: "nobody@x.io",
    })
    expect(page.rows).toEqual([])
    expect(platformAiUsageRepository.listForTenant).not.toHaveBeenCalled()
  })

  test("summarizeForScope sums the scope's tenant with the list's filters", async () => {
    const totals = {
      calls: 4,
      inputTokens: 10,
      outputTokens: 20,
      audioDurationMs: 2125,
      costMicroUsd: 5,
      creditsCharged: "0.007",
    }
    platformAiUsageRepository.summarizeForTenant.mockResolvedValue(totals)
    userRepository.findIdByEmail.mockResolvedValue({ id: "a" })

    await expect(
      aiPlatformUsageService.summarizeForScope({
        scope: { kind: "reseller", userId: "x", tenantId: "7" },
        from: "2026-12-01",
        to: "2026-12-31",
        ownerEmail: "A@x.io",
        provider: "gemini",
        model: "m",
      }),
    ).resolves.toEqual(totals)
    expect(userRepository.findIdByEmail).toHaveBeenCalledWith({
      tenantId: "7",
      email: "a@x.io",
    })
    expect(platformAiUsageRepository.summarizeForTenant).toHaveBeenCalledWith({
      tenantId: "7",
      from: "2026-12-01",
      to: "2026-12-31",
      ownerId: "a",
      workspaceId: undefined,
      provider: "gemini",
      model: "m",
    })
  })

  test("summarizeForScope is zero for an email unknown in the tenant", async () => {
    userRepository.findIdByEmail.mockResolvedValue(undefined)
    await expect(
      aiPlatformUsageService.summarizeForScope({
        scope: { kind: "platform" },
        from: "2026-12-01",
        to: "2026-12-31",
        ownerEmail: "nobody@x.io",
      }),
    ).resolves.toEqual({
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      audioDurationMs: 0,
      costMicroUsd: 0,
      creditsCharged: "0.000",
    })
    expect(platformAiUsageRepository.summarizeForTenant).not.toHaveBeenCalled()
  })

  test("purgeExpired deletes rows older than 400 days in bounded batches", async () => {
    platformAiUsageRepository.deleteBefore.mockResolvedValue({
      deleted: 0,
      batches: 1,
      done: true,
    })

    await aiPlatformUsageService.purgeExpired(new Date("2026-12-17T10:00:00Z"))

    expect(platformAiUsageRepository.deleteBefore).toHaveBeenCalledWith({
      beforeDay: "2025-11-12",
      batchSize: 5000,
      maxBatches: 20,
    })
  })
})

const { aiPlatformChargeService, withPlatformOperation } = await import(
  "../src/ai-platform/charge-service"
)
const { ownerSlotLimit } = await import("../src/ai-platform/owner-slots")
const metered = (grant = billing()) =>
  aiPlatformChargeService.forModel(grant, "gpt-mini", "gpt-real", "chat")
const success = {
  providerOutcome: "completed" as const,
  usage: { inputTokens: 1000, outputTokens: 500 },
}

describe("per-dispatch charge ledger", () => {
  beforeEach(() => {
    redisEval.mockResolvedValue(1)
    chargeRepository.begin.mockResolvedValue("created")
    chargeRepository.saveEvidence.mockResolvedValue(true)
    chargeRepository.settle.mockResolvedValue({
      applied: true,
      balance: { remaining: "2.200000" },
    })
    userQuotaRepository.getAiCredits.mockResolvedValue({
      remaining: "10.000000",
    })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  test("a late Redis success releases the exact holder after the 5s deadline", async () => {
    vi.useFakeTimers()
    redisEval.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(1), 6000)),
    )
    const denied = expect(
      metered().begin(new AbortController().signal),
    ).rejects.toMatchObject({ reason: "platformBusy" })
    await vi.waitFor(() => expect(redisEval).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(5000)
    await denied
    expect(redisEval).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(redisEval.mock.calls[1].slice(4, 6)).toEqual([
      "release",
      redisEval.mock.calls[0][5],
    ])
    expect(chargeRepository.begin).not.toHaveBeenCalled()
  })
  test("a late admission commit is closed before dispatch", async () => {
    vi.useFakeTimers()
    chargeRepository.begin.mockImplementationOnce(() => {
      vi.setSystemTime(Date.now() + 6000)
      return Promise.resolve("created")
    })
    await expect(
      metered().begin(new AbortController().signal),
    ).rejects.toMatchObject({ reason: "platformBusy" })
    expect(chargeRepository.fail).toHaveBeenCalledWith(
      expect.any(String),
      "admissionTimeout",
    )
    expect(chargeRepository.settle).not.toHaveBeenCalled()
  })
  test("owner contention is cancellable during backoff", async () => {
    vi.useFakeTimers()
    redisEval.mockResolvedValueOnce(0)
    const ctrl = new AbortController()
    const denied = expect(metered().begin(ctrl.signal)).rejects.toMatchObject({
      name: "AbortError",
    })
    await vi.waitFor(() => expect(redisEval).toHaveBeenCalledTimes(1))
    ctrl.abort()
    await denied
    expect(chargeRepository.begin).not.toHaveBeenCalled()
  })
  test("the heartbeat refreshes both leases until settlement and release errors cannot retry a debit", async () => {
    vi.useFakeTimers()
    redisEval.mockResolvedValueOnce(0)
    const pending = metered().begin(new AbortController().signal)
    await vi.waitFor(() => expect(redisEval).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(300)
    const call = await pending
    chargeRepository.renew
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("offline"))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(redisEval.mock.calls[2].slice(4, 6)).toEqual([
      "renew",
      redisEval.mock.calls[1][5],
    ])
    expect(chargeRepository.renew).toHaveBeenCalledTimes(3)
    redisEval.mockRejectedValueOnce(new Error("offline"))
    await call.complete(success)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(chargeRepository.renew).toHaveBeenCalledTimes(3)
    expect(chargeRepository.settle).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(
      { ownerId: "a" },
      "AI Platform slot release failed",
    )
  })
  test("per-call pricing requires a completed provider call even with partial token evidence", async () => {
    const model = metered(
      billing({
        models: [
          {
            model: "gpt-mini",
            pricing: { type: "perCall", microUsdPerCall: 1000 },
          },
        ],
      }),
    )
    const call = await model.begin(new AbortController().signal)
    await call.complete({
      ...success,
      providerOutcome: "interrupted",
      verifiedBillable: true,
    })
    expect(chargeRepository.fail).toHaveBeenCalledWith(
      call.callId,
      "interrupted",
      expect.objectContaining({ costMicroUsd: null }),
    )
    expect(chargeRepository.settle).not.toHaveBeenCalled()
  })
  test.each([
    ["0.000001", 1],
    ["99.999999", 1],
    ["100", 5],
    ["999.999999", 5],
    ["1000", 20],
  ])("tier at %s", (balance, limit) => {
    expect(ownerSlotLimit(balance)).toBe(limit)
  })
  test("rounds once, debits once on duplicate finish and invalidates after settlement", async () => {
    const call = await metered().begin(new AbortController().signal)
    await Promise.all([call.complete(success), call.complete(success)])
    expect(chargeRepository.settle).toHaveBeenCalledExactlyOnceWith(
      call.callId,
      expect.objectContaining({
        creditsCharged: "7.800",
        costMicroUsd: "6000",
      }),
    )
    expect(userQuotaService.invalidate).toHaveBeenCalledExactlyOnceWith("a")
    expect(redisEval).toHaveBeenCalledTimes(2)
  })
  test("fixed charge is known before dispatch and rejected by the locked quota check", async () => {
    chargeRepository.begin.mockResolvedValueOnce("creditsExhausted")
    const model = metered(
      billing({
        models: [
          {
            model: "gpt-mini",
            pricing: { type: "perCall", microUsdPerCall: 1000 },
          },
        ],
      }),
    )
    await expect(
      model.begin(new AbortController().signal),
    ).rejects.toMatchObject({ reason: "creditsExhausted" })
    expect(chargeRepository.begin).toHaveBeenCalledWith(
      expect.objectContaining({ fixedCredits: "1.300", maxConcurrent: 1 }),
    )
    expect(redisEval).toHaveBeenCalledTimes(2)
  })
  test("per-minute overdraft uses the millisecond measurement", async () => {
    const model = metered(
      billing({
        models: [
          {
            model: "gpt-mini",
            pricing: { type: "perMinute", microUsdPerMinute: 4500 },
          },
        ],
      }),
    )
    chargeRepository.settle.mockResolvedValueOnce({
      applied: true,
      balance: { remaining: "-0.300000" },
    })
    const call = await model.begin(new AbortController().signal)
    await call.complete({
      providerOutcome: "completed",
      usage: { audioDurationMs: 30_000 },
    })
    expect(chargeRepository.settle).toHaveBeenCalledWith(
      call.callId,
      expect.objectContaining({
        costMicroUsd: "2250",
        creditsCharged: "2.925",
      }),
    )
    expect(logger.warn).toHaveBeenCalled()
  })
  test("records free calls at cost without acquiring paid capacity", async () => {
    const call = await metered(billing({ free: true, keyOwnerId: "a" })).begin(
      new AbortController().signal,
    )
    await call.complete(success)
    expect(redisEval).not.toHaveBeenCalled()
    expect(chargeRepository.settle).toHaveBeenCalledWith(
      call.callId,
      expect.objectContaining({
        creditsCharged: "0.000",
        costMicroUsd: "6000",
      }),
    )
  })
  test("only independent confirmation permits billing an interrupted response", async () => {
    const model = metered(
      billing({
        models: [
          {
            model: "gpt-mini",
            pricing: {
              type: "token",
              inputMicroUsdPer1M: 150_000,
              outputMicroUsdPer1M: 600_000,
            },
          },
        ],
      }),
    )
    const response = {
      providerOutcome: "interrupted" as const,
      usage: { inputTokens: 100, outputTokens: 50 },
    }
    const unconfirmed = await model.begin(new AbortController().signal)
    await unconfirmed.complete(response)
    expect(chargeRepository.settle).not.toHaveBeenCalled()
    const confirmed = await model.begin(new AbortController().signal)
    await confirmed.complete({ ...response, verifiedBillable: true })
    await confirmed.complete(response)
    expect(chargeRepository.settle).toHaveBeenCalledExactlyOnceWith(
      confirmed.callId,
      expect.objectContaining({
        creditsCharged: "0.059",
        providerOutcome: "interrupted",
      }),
    )
  })
  test("Gemini embeddings debit input tokens once and skip missing counts", async () => {
    const model = "gemini-embedding-001"
    const grant = billing({
      provider: "gemini",
      markupBps: 2000,
      models: [
        { model, pricing: { type: "embedding", inputMicroUsdPer1M: 150_000 } },
      ],
    })
    const meter = aiPlatformChargeService.forModel(
      grant,
      model,
      model,
      "embedding",
    )
    const call = await meter.begin(new AbortController().signal)
    await call.complete({
      providerOutcome: "completed",
      usage: { inputTokens: 1000 },
    })
    await call.complete({
      providerOutcome: "completed",
      usage: { inputTokens: 1000 },
    })
    const missing = await meter.begin(new AbortController().signal)
    await missing.complete({ providerOutcome: "completed", usage: {} })
    expect(chargeRepository.settle).toHaveBeenCalledExactlyOnceWith(
      call.callId,
      expect.objectContaining({ costMicroUsd: "150", creditsCharged: "0.180" }),
    )
    expect(chargeRepository.fail).toHaveBeenCalledWith(
      missing.callId,
      "missingUsage",
      expect.objectContaining({ costMicroUsd: null }),
    )
  })
  test("missing mandatory counts fail closed without partial charge", async () => {
    const call = await metered().begin(new AbortController().signal)
    await call.complete({
      providerOutcome: "completed",
      usage: { inputTokens: 1000 },
    })
    expect(chargeRepository.fail).toHaveBeenCalledWith(
      call.callId,
      "missingUsage",
      expect.objectContaining({ costMicroUsd: null }),
    )
    expect(chargeRepository.settle).not.toHaveBeenCalled()
  })
  test("commit ACK loss checks durable status before retry", async () => {
    chargeRepository.settle.mockRejectedValueOnce(new Error("lost ACK"))
    chargeRepository.findByCallId.mockResolvedValueOnce({ status: "settled" })
    const call = await metered().begin(new AbortController().signal)
    await call.complete(success)
    expect(chargeRepository.settle).toHaveBeenCalledTimes(1)
    expect(chargeRepository.saveEvidence).not.toHaveBeenCalled()
    expect(userQuotaService.invalidate).toHaveBeenCalledWith("a")
  })
  test("rollback survives a transient read failure followed by a failed evidence write", async () => {
    vi.useFakeTimers()
    chargeRepository.settle.mockRejectedValueOnce(new Error("rollback"))
    chargeRepository.findByCallId
      .mockRejectedValueOnce(new Error("read disconnected"))
      .mockResolvedValueOnce({ status: "pending", evidenceCredits: null })
      .mockResolvedValueOnce({ status: "pending", evidenceCredits: null })
    chargeRepository.saveEvidence.mockRejectedValueOnce(
      new Error("write disconnected"),
    )
    const call = await metered().begin(new AbortController().signal)
    const completion = call.complete(success)
    await vi.advanceTimersByTimeAsync(299)
    expect(chargeRepository.saveEvidence).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await completion
    expect(chargeRepository.begin).toHaveBeenCalledTimes(1)
    expect(chargeRepository.settle).toHaveBeenCalledTimes(1)
    expect(chargeRepository.findByCallId.mock.calls).toEqual([
      [call.callId],
      [call.callId],
      [call.callId],
    ])
    expect(chargeRepository.saveEvidence).toHaveBeenCalledTimes(2)
    expect(chargeRepository.saveEvidence.mock.calls[1]).toEqual(
      chargeRepository.saveEvidence.mock.calls[0],
    )
    expect(chargeRepository.saveEvidence).toHaveBeenLastCalledWith(
      call.callId,
      expect.objectContaining({
        creditsCharged: "7.800",
        costMicroUsd: "6000",
        usage: success.usage,
      }),
    )
    expect(chargeRepository.fail).not.toHaveBeenCalled()
    expect(userQuotaService.invalidate).not.toHaveBeenCalled()
  })
  test.each([
    { status: "pending", evidenceCredits: "7.800" },
    { status: "settled", free: false },
    { status: "failed" },
  ])("rechecks $status after losing the evidence write ACK", async (row) => {
    vi.useFakeTimers()
    chargeRepository.settle.mockRejectedValueOnce(new Error("rollback"))
    chargeRepository.findByCallId
      .mockResolvedValueOnce({ status: "pending", evidenceCredits: null })
      .mockResolvedValueOnce(row)
    chargeRepository.saveEvidence.mockRejectedValueOnce(new Error("lost ACK"))
    const call = await metered().begin(new AbortController().signal)
    const completion = call.complete(success)
    await vi.advanceTimersByTimeAsync(100)
    await completion
    expect(chargeRepository.findByCallId).toHaveBeenCalledTimes(2)
    expect(chargeRepository.saveEvidence).toHaveBeenCalledTimes(1)
    expect(chargeRepository.settle).toHaveBeenCalledTimes(1)
    expect(chargeRepository.fail).not.toHaveBeenCalled()
    expect(userQuotaService.invalidate).toHaveBeenCalledTimes(
      row.status === "settled" ? 1 : 0,
    )
  })
  test("an extended outage stops after two retries and logs the unconfirmed settlement", async () => {
    vi.useFakeTimers()
    chargeRepository.settle.mockRejectedValueOnce(new Error("lost ACK"))
    for (let i = 0; i < 3; i++) {
      chargeRepository.findByCallId.mockRejectedValueOnce(new Error("offline"))
    }
    const call = await metered().begin(new AbortController().signal)
    const completion = call.complete(success)
    await vi.advanceTimersByTimeAsync(1000)
    await completion
    expect(chargeRepository.findByCallId).toHaveBeenCalledTimes(3)
    expect(chargeRepository.settle).toHaveBeenCalledTimes(1)
    expect(chargeRepository.fail).not.toHaveBeenCalled()
    expect(chargeRepository.saveEvidence).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ callId: call.callId, usage: success.usage }),
      "AI Platform settlement unconfirmed",
    )
    expect(redisEval.mock.calls.at(-1)?.[4]).toBe("release")
  })
  test("a rolled back debit is recovered with the original amount, never redispatched", async () => {
    chargeRepository.settle.mockRejectedValueOnce(new Error("rollback"))
    chargeRepository.findByCallId.mockResolvedValueOnce({ status: "pending" })
    const call = await metered().begin(new AbortController().signal)
    await call.complete(success)
    expect(chargeRepository.saveEvidence).toHaveBeenCalledWith(
      call.callId,
      expect.objectContaining({ creditsCharged: "7.800" }),
    )
    chargeRepository.listExpiredPending.mockResolvedValueOnce([
      {
        callId: call.callId,
        ownerId: "a",
        evidenceCredits: "7.800",
        costMicroUsd: "6000",
      },
    ])
    await aiPlatformChargeService.recoverExpired()
    expect(chargeRepository.settle).toHaveBeenLastCalledWith(
      call.callId,
      expect.objectContaining({ creditsCharged: "7.800" }),
    )
    expect(chargeRepository.begin).toHaveBeenCalledTimes(1)
  })
  test("quota disappears and recovery exhausts the single retry", async () => {
    chargeRepository.listExpiredPending.mockResolvedValueOnce([
      {
        callId: "old",
        ownerId: "a",
        evidenceCredits: "7.800",
        costMicroUsd: "6000",
      },
    ])
    chargeRepository.settle.mockRejectedValueOnce(new Error("quota missing"))
    chargeRepository.findByCallId.mockResolvedValueOnce({ status: "pending" })
    const now = new Date()
    await aiPlatformChargeService.recoverExpired(now)
    expect(chargeRepository.failExpired).toHaveBeenCalledWith(
      "old",
      now,
      "settlementFailed",
      "7.800",
    )
  })
  test("overflow cannot increment quota or start another provider attempt", async () => {
    chargeRepository.settle.mockRejectedValueOnce({ cause: { code: "22003" } })
    chargeRepository.findByCallId.mockResolvedValueOnce({ status: "pending" })
    const call = await metered().begin(new AbortController().signal)
    await call.complete(success)
    expect(chargeRepository.fail).toHaveBeenCalledWith(
      call.callId,
      "numericOverflow",
      expect.anything(),
    )
    expect(userQuotaService.invalidate).not.toHaveBeenCalled()
  })
  test("same operation replay is suppressed while distinct calls have distinct ids", async () => {
    const run = () =>
      withPlatformOperation(
        { operationId: "job-1", feature: "test" },
        async () => {
          const model = metered()
          const call = await model.begin(new AbortController().signal)
          await call.complete(success)
          const next = await model.begin(new AbortController().signal)
          expect(call.callId).not.toBe(next.callId)
          await next.complete(success)
        },
      )
    await run()
    chargeRepository.begin.mockResolvedValueOnce("duplicate")
    await expect(run()).rejects.toMatchObject({ reason: "callReplayed" })
    expect(chargeRepository.begin.mock.calls[2][0].callId).toEqual(
      chargeRepository.begin.mock.calls[0][0].callId,
    )
    expect(chargeRepository.settle).toHaveBeenCalledTimes(2)
  })
  test("worker operations retain each call's feature without changing replay identity", async () => {
    const features = [
      "chat",
      "embedding",
      "aiGenerateText",
      "aiGenerateTextAgent",
      "aiGenerateImage",
      "aiEditImage",
      "aiAnalyzeImage",
      "aiSpeechToText",
      "aiTextToSpeech",
      "aiExtractData",
    ]
    const run = () =>
      withPlatformOperation(
        {
          operationId: "media-job",
          feature: "sendFlowStep",
          jobId: "job-media",
        },
        async () => {
          for (const feature of features) {
            const call = await aiPlatformChargeService
              .forModel(billing(), "gpt-mini", "gpt-real", feature)
              .begin(new AbortController().signal)
            await call.complete(success)
          }
        },
      )
    await run()
    const snapshots = chargeRepository.begin.mock.calls.map(([row]) => row)
    expect(snapshots.map((row) => row.feature)).toEqual(features)
    expect(chargeRepository.settle).toHaveBeenCalledTimes(features.length)
    expect(new Set(snapshots.map((row) => row.runId)).size).toBe(1)
    expect(new Set(snapshots.map((row) => row.callId)).size).toBe(
      features.length,
    )
    chargeRepository.begin.mockResolvedValueOnce("duplicate")
    await expect(run()).rejects.toMatchObject({ reason: "callReplayed" })
    expect(chargeRepository.begin.mock.calls.at(-1)?.[0].callId).toBe(
      snapshots[0].callId,
    )
  })
  test("an expired pending call without evidence fails with zero debit", async () => {
    chargeRepository.listExpiredPending.mockResolvedValueOnce([
      { callId: "old", ownerId: "a", evidenceCredits: null },
    ])
    chargeRepository.failExpired.mockResolvedValueOnce(true)
    const now = new Date()
    await aiPlatformChargeService.recoverExpired(now)
    expect(chargeRepository.failExpired).toHaveBeenCalledWith(
      "old",
      now,
      "evidenceUnavailable",
    )
    expect(chargeRepository.settle).not.toHaveBeenCalled()
  })
  test("a replay is recognized even after the debit exhausts the balance", async () => {
    userQuotaRepository.getAiCredits.mockResolvedValueOnce({
      remaining: "-0.300000",
    })
    chargeRepository.findByCallId.mockResolvedValueOnce({ status: "settled" })
    await expect(
      withPlatformOperation(
        { operationId: "first", jobId: "1", feature: "test" },
        () => metered().begin(new AbortController().signal),
      ),
    ).rejects.toMatchObject({ reason: "callReplayed" })
    expect(chargeRepository.begin).not.toHaveBeenCalled()
  })
  test("aborting an idle stream returns the slot and closes the charge once", async () => {
    const ctrl = new AbortController()
    const call = await metered().begin(ctrl.signal)
    ctrl.abort()
    await call.complete(success)
    expect(chargeRepository.fail).toHaveBeenCalledWith(
      call.callId,
      "aborted",
      expect.anything(),
    )
    expect(chargeRepository.settle).not.toHaveBeenCalled()
    expect(redisEval).toHaveBeenCalledTimes(2)
  })
})
