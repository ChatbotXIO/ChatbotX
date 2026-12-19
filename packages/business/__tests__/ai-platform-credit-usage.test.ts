import { beforeEach, describe, expect, test, vi } from "vitest"

const userQuotaRepository = {
  getAiCredits: vi.fn(),
  incrementAiCreditUsed: vi.fn(),
}
const platformAiUsageRepository = {
  addDaily: vi.fn(),
  listForTenant: vi.fn(),
  summarizeForTenant: vi.fn(),
  deleteBefore: vi.fn(),
}
const userRepository = { findIdByEmail: vi.fn(), listEmails: vi.fn() }
const workspaceRepository = { listNames: vi.fn() }
vi.mock("@chatbotx.io/database/repositories", () => ({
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
vi.mock("@chatbotx.io/encryption", () => ({ encryptUtils: {} }))
vi.mock("@chatbotx.io/redis", () => ({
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

const usage = { inputTokens: 1000, outputTokens: 500 }

beforeEach(() => {
  vi.clearAllMocks()
  userQuotaRepository.incrementAiCreditUsed.mockResolvedValue({
    limit: "10.000",
    used: "7.800",
    remaining: "2.200",
  })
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

describe("charge", () => {
  test("adds cost × (1 + markup) to aiCreditUsed, drops the quota cache, records Daily", async () => {
    // 1,000 in × $2/1M + 500 out × $8/1M = $0.006 = 6 credits; +30% = 7.8.
    const result = await aiPlatformCreditService.charge(billing(), {
      model: "gpt-mini",
      usage,
    })

    expect(result.milliCredits).toBe(7800n)
    expect(result.costMicroUsd).toBe(6000n)
    expect(userQuotaRepository.incrementAiCreditUsed).toHaveBeenCalledWith(
      "a",
      "7.800",
    )
    expect(userQuotaService.invalidate).toHaveBeenCalledWith("a")
    expect(platformAiUsageRepository.addDaily).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "1",
        ownerId: "a",
        workspaceId: "ws-1",
        provider: "openai",
        model: "gpt-mini",
        calls: 1,
        inputTokens: 1000,
        outputTokens: 500,
        audioDurationMs: 0,
        costMicroUsd: 6000,
        creditsCharged: "7.800",
      }),
    )
  })

  test("records audio duration without treating it as extra tokens", async () => {
    const result = await aiPlatformCreditService.charge(billing(), {
      model: "gpt-mini",
      usage: { ...usage, audioDurationMs: 2125 },
    })
    expect(result.milliCredits).toBe(7800n)
    expect(platformAiUsageRepository.addDaily).toHaveBeenCalledWith(
      expect.objectContaining({ ...usage, audioDurationMs: 2125 }),
    )
  })

  test("free: charges nothing but still records the cost price in Daily", async () => {
    const result = await aiPlatformCreditService.charge(
      billing({ free: true }),
      { model: "gpt-mini", usage },
    )

    expect(result.milliCredits).toBe(0n)
    expect(userQuotaRepository.incrementAiCreditUsed).not.toHaveBeenCalled()
    expect(userQuotaService.invalidate).not.toHaveBeenCalled()
    expect(platformAiUsageRepository.addDaily).toHaveBeenCalledWith(
      expect.objectContaining({ costMicroUsd: 6000, creditsCharged: "0.000" }),
    )
  })

  test("missing token counts count as 0 and are logged with provider and model", async () => {
    const result = await aiPlatformCreditService.charge(billing(), {
      model: "gpt-mini",
      usage: { inputTokens: 1000, outputTokens: undefined },
    })

    // 1,000 × $2/1M = 2 credits; +30% = 2.6.
    expect(result).toMatchObject({ milliCredits: 2600n, usageMissing: true })
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "openai", model: "gpt-mini" }),
      expect.stringContaining("usageMissing"),
    )
  })

  test("a failed Daily write is logged and does not fail the charge", async () => {
    platformAiUsageRepository.addDaily.mockRejectedValue(new Error("db down"))

    await expect(
      aiPlatformCreditService.charge(billing(), { model: "gpt-mini", usage }),
    ).resolves.toMatchObject({ milliCredits: 7800n })
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ credits: "7.800" }),
      expect.stringContaining("daily usage"),
    )
  })

  test("a failed aiCreditUsed write is logged with the credits and thrown", async () => {
    userQuotaRepository.incrementAiCreditUsed.mockRejectedValue(
      new Error("db down"),
    )

    await expect(
      aiPlatformCreditService.charge(billing(), { model: "gpt-mini", usage }),
    ).rejects.toThrow("db down")
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ credits: "7.800", workspaceId: "ws-1" }),
      expect.stringContaining("aiCreditUsed"),
    )
  })

  test("a model with no price charges nothing and is logged", async () => {
    const result = await aiPlatformCreditService.charge(billing(), {
      model: "unknown",
      usage,
    })

    expect(result.milliCredits).toBe(0n)
    expect(userQuotaRepository.incrementAiCreditUsed).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalled()
  })

  test("no path writes aiCreditLimit", () => {
    expect(Object.keys(userQuotaRepository)).not.toContain("setAiCreditLimit")
    expect(
      Object.getOwnPropertyNames(
        Object.getPrototypeOf(aiPlatformCreditService),
      ),
    ).not.toContain("adjust")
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

test("does not record an uncollected debit as charged when the quota disappeared", async () => {
  userQuotaRepository.incrementAiCreditUsed.mockResolvedValueOnce(undefined)
  await expect(
    aiPlatformCreditService.charge(billing(), { model: "gpt-mini", usage }),
  ).rejects.toThrow("quota disappeared")
  expect(platformAiUsageRepository.addDaily).not.toHaveBeenCalled()
})
test("warns on overdraft and records the actual minute debit", async () => {
  userQuotaRepository.incrementAiCreditUsed.mockResolvedValueOnce({
    remaining: "-0.001",
  })
  const model = "gpt-transcribe"
  await aiPlatformCreditService.charge(
    billing({
      models: [
        { model, pricing: { type: "perMinute", microUsdPerMinute: 4500 } },
      ],
    }),
    { model, usage: { audioDurationMs: 59_900 } },
  )
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ remaining: "-0.001" }),
    expect.any(String),
  )
  expect(platformAiUsageRepository.addDaily).toHaveBeenCalledWith(
    expect.objectContaining({
      audioDurationMs: 59_900,
      costMicroUsd: 4493,
      creditsCharged: "5.841",
    }),
  )
})
