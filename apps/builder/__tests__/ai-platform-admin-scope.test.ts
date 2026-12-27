// @vitest-environment node

/**
 * The AI Platform admin screens decide whose configuration they edit on the
 * server: only the screen kind comes from the client. A super admin gets the
 * platform (ChatbotX) scope; a reseller gets their own active tenant and
 * nothing else; everyone else is refused.
 */

import { beforeEach, describe, expect, test, vi } from "vitest"

const NOT_FOUND = new Error("NOT_FOUND")

const mocks = vi.hoisted(() => ({
  cloud: true,
  canConfigureResellerAi: vi.fn(),
  getCurrentUser: vi.fn(),
  isSuperAdmin: vi.fn(),
  findByOwner: vi.fn(),
  getPrices: vi.fn(),
  listUsage: vi.fn(),
  summarizeUsage: vi.fn(),
  listTransactions: vi.fn(),
  summarizeTransactions: vi.fn(),
  findTransaction: vi.fn(),
  saveKey: vi.fn(),
  setMarkup: vi.fn(),
  deactivateProvider: vi.fn(),
}))

vi.mock("server-only", () => ({}))
vi.mock("@/env", () => ({ isCloud: () => mocks.cloud }))
vi.mock("@/lib/auth/utils", () => ({ getCurrentUser: mocks.getCurrentUser }))
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw NOT_FOUND
  },
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@chatbotx.io/business", () => ({
  isSuperAdmin: mocks.isSuperAdmin,
  tenantService: { findByOwner: mocks.findByOwner },
  userQuotaService: { canConfigureResellerAi: mocks.canConfigureResellerAi },
}))
vi.mock("@chatbotx.io/business/ai-platform", async () => {
  const types = await import("@chatbotx.io/business/ai-platform/client")
  return {
    ...types,
    tenantOfScope: (scope: { kind: string; tenantId?: string }) =>
      scope.kind === "platform" ? "1" : scope.tenantId,
    aiPlatformPriceSuggestionService: { getPrices: mocks.getPrices },
    aiPlatformTransactionService: {
      listForScope: mocks.listTransactions,
      summarizeForScope: mocks.summarizeTransactions,
      findForScope: mocks.findTransaction,
    },
    aiPlatformUsageService: {
      listForScope: mocks.listUsage,
      summarizeForScope: mocks.summarizeUsage,
    },
    aiPlatformCredentialService: {
      saveKey: mocks.saveKey,
      setMarkup: mocks.setMarkup,
      deactivateProvider: mocks.deactivateProvider,
    },
  }
})
vi.mock("@/lib/safe-action", () => ({
  authActionClient: {
    bindArgsSchemas: () => ({
      inputSchema: () => ({ action: (handler: unknown) => handler }),
    }),
  },
}))

const {
  resolveAiPlatformScope,
  requireAiPlatformScope,
  canShowResellerAiSettings,
} = await import("../src/features/ai-platform/scope")

type Handler = (props: {
  ctx: { user: { id: string } }
  bindArgsParsedInputs: ["platform" | "reseller"]
  parsedInput: Record<string, unknown>
}) => Promise<unknown>

const lookup = (
  await import("../src/features/ai-platform/actions/suggest-prices.action")
).suggestAiPlatformPricesAction as unknown as Handler

const saveMarkup = (
  await import("../src/features/ai-platform/actions/save-markup.action")
).saveAiPlatformMarkupAction as unknown as Handler
const saveCredential = (
  await import("../src/features/ai-platform/actions/save-credential.action")
).saveAiPlatformCredentialAction as unknown as Handler

const deactivateProvider = (
  await import("../src/features/ai-platform/actions/deactivate-provider.action")
).deactivateAiPlatformProviderAction as unknown as Handler

const listUsage = (
  await import("../src/features/ai-platform/actions/list-usage.action")
).listAiPlatformUsageAction as unknown as Handler
const summarizeUsage = (
  await import("../src/features/ai-platform/actions/summarize-usage.action")
).summarizeAiPlatformUsageAction as unknown as Handler
const {
  listAiPlatformUsageSchema,
  summarizeAiPlatformUsageSchema,
  listAiPlatformTransactionsSchema,
  summarizeAiPlatformTransactionsSchema,
  findAiPlatformTransactionSchema,
} = await import("../src/features/ai-platform/schema/action")

const transactions = await import(
  "../src/features/ai-platform/actions/transactions.action"
)

const reseller = (id: string, tenantId: string, status = "active") =>
  mocks.findByOwner.mockImplementation(async (ownerId: string) =>
    ownerId === id ? { id: tenantId, status } : undefined,
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.cloud = true
  mocks.canConfigureResellerAi.mockResolvedValue(true)
  mocks.isSuperAdmin.mockResolvedValue(false)
  mocks.findByOwner.mockResolvedValue(undefined)
})

describe("resolveAiPlatformScope", () => {
  test("platform needs a super admin", async () => {
    await expect(
      resolveAiPlatformScope("platform", { id: "5" }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })

    mocks.isSuperAdmin.mockResolvedValue(true)
    await expect(
      resolveAiPlatformScope("platform", { id: "5" }),
    ).resolves.toEqual({ kind: "platform" })
  })

  test("reseller is the caller's own active tenant", async () => {
    reseller("10", "7")
    await expect(
      resolveAiPlatformScope("reseller", { id: "10" }),
    ).resolves.toEqual({ kind: "reseller", userId: "10", tenantId: "7" })
    expect(mocks.findByOwner).toHaveBeenCalledWith("10")
  })

  test("no tenant, a suspended tenant or a self-hosted install is refused", async () => {
    await expect(
      resolveAiPlatformScope("reseller", { id: "10" }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })

    reseller("10", "7", "suspended")
    await expect(
      resolveAiPlatformScope("reseller", { id: "10" }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })

    reseller("10", "7")
    mocks.cloud = false
    await expect(
      resolveAiPlatformScope("reseller", { id: "10" }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
  })

  test("a super admin is not a reseller of someone else's tenant", async () => {
    mocks.isSuperAdmin.mockResolvedValue(true)
    reseller("10", "7")
    await expect(
      resolveAiPlatformScope("reseller", { id: "5" }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
  })

  test("the page-side check turns a refusal into a 404", async () => {
    mocks.getCurrentUser.mockResolvedValue(null)
    await expect(requireAiPlatformScope("platform")).rejects.toBe(NOT_FOUND)

    mocks.getCurrentUser.mockResolvedValue({ id: "10" })
    await expect(requireAiPlatformScope("platform")).rejects.toBe(NOT_FOUND)

    reseller("10", "7")
    await expect(requireAiPlatformScope("reseller")).resolves.toEqual({
      kind: "reseller",
      userId: "10",
      tenantId: "7",
    })
  })
})

describe("actions", () => {
  test("revoking resale blocks an open editor but preserves scoped history", async () => {
    reseller("10", "7")
    mocks.getCurrentUser.mockResolvedValue({ id: "10" })
    expect(await canShowResellerAiSettings()).toBe(true)
    mocks.canConfigureResellerAi.mockResolvedValue(false)
    expect(await canShowResellerAiSettings()).toBe(false)
    await expect(requireAiPlatformScope("reseller")).rejects.toBe(NOT_FOUND)
    const request: Parameters<Handler>[0] = {
      ctx: { user: { id: "10" } },
      bindArgsParsedInputs: ["reseller"],
      parsedInput: { markupPercent: 12.5 },
    }
    await expect(saveMarkup(request)).rejects.toMatchObject({
      httpStatusCode: 403,
    })
    expect(mocks.setMarkup).not.toHaveBeenCalled()
    expect(mocks.canConfigureResellerAi).toHaveBeenCalledWith("10")
    await expect(
      requireAiPlatformScope("reseller", "usage"),
    ).resolves.toMatchObject({ tenantId: "7" })
    await (transactions.listAiPlatformTransactionsAction as unknown as Handler)(
      { ...request, parsedInput: {} },
    )
    expect(mocks.listTransactions).toHaveBeenCalledWith({
      scope: { kind: "reseller", userId: "10", tenantId: "7" },
    })
  })

  test.each([
    [transactions.listAiPlatformTransactionsAction, mocks.listTransactions],
    [
      transactions.summarizeAiPlatformTransactionsAction,
      mocks.summarizeTransactions,
    ],
    [transactions.findAiPlatformTransactionAction, mocks.findTransaction],
  ] as const)("transaction reads always derive scope from the caller", async (action, service) => {
    const run = action as unknown as Handler
    const request = {
      ctx: { user: { id: "10" } },
      parsedInput: { callId: "call-1", scope: { kind: "platform" } },
    }
    await expect(
      run({ ...request, bindArgsParsedInputs: ["reseller"] }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    await expect(
      run({ ...request, bindArgsParsedInputs: ["platform"] }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(service).not.toHaveBeenCalled()
    reseller("10", "7")
    await run({ ...request, bindArgsParsedInputs: ["reseller"] })
    expect(service).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { kind: "reseller", userId: "10", tenantId: "7" },
      }),
    )
    mocks.isSuperAdmin.mockResolvedValue(true)
    await run({ ...request, bindArgsParsedInputs: ["platform"] })
    expect(service).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "platform" } }),
    )
  })

  test("transaction summary uses exactly the list filters across pages, ID lookup ignores dates", () => {
    const filters = {
      from: "2026-12-21",
      to: "2026-12-22",
      status: "failed",
      free: false,
      feature: "translation",
      model: "gpt",
      provider: "openai",
      workspaceId: "12",
      ownerEmail: "a@example.org",
    }
    const cursor = { createdAt: "2026-12-21T23:59:59.123Z", callId: "call-1" }
    const input = {
      ...filters,
      cursor,
      tenantId: "9",
      keyOwnerId: "22",
      callId: "old-id",
    }
    expect(listAiPlatformTransactionsSchema.parse(input)).toEqual({
      ...filters,
      cursor,
    })
    expect(summarizeAiPlatformTransactionsSchema.parse(input)).toEqual(filters)
    expect(findAiPlatformTransactionSchema.parse(input)).toEqual({
      callId: "old-id",
    })
    expect(
      listAiPlatformTransactionsSchema.safeParse({ ...input, status: "other" })
        .success,
    ).toBe(false)
    expect(
      listAiPlatformTransactionsSchema.safeParse({
        ...input,
        cursor: { ...cursor, createdAt: "not-a-time" },
      }).success,
    ).toBe(false)
  })
  test("the usage list reads only the caller's scope", async () => {
    reseller("10", "7")
    mocks.listUsage.mockResolvedValue({ rows: [], nextCursor: undefined })
    await listUsage({
      ctx: { user: { id: "10" } },
      bindArgsParsedInputs: ["reseller"],
      parsedInput: { from: "2026-12-01", to: "2026-12-17", model: "gpt" },
    })
    expect(mocks.listUsage).toHaveBeenCalledWith({
      scope: expect.objectContaining({ kind: "reseller", tenantId: "7" }),
      from: "2026-12-01",
      to: "2026-12-17",
      model: "gpt",
      limit: 100,
    })
  })

  test("the usage totals read only the caller's scope, with the provider filter", async () => {
    reseller("10", "7")
    mocks.summarizeUsage.mockResolvedValue({
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      audioDurationMs: 0,
      costMicroUsd: 0,
      creditsCharged: "0.000",
    })
    await summarizeUsage({
      ctx: { user: { id: "10" } },
      bindArgsParsedInputs: ["reseller"],
      parsedInput: { from: "2026-12-01", to: "2026-12-17", provider: "gemini" },
    })
    expect(mocks.summarizeUsage).toHaveBeenCalledWith({
      scope: { kind: "reseller", userId: "10", tenantId: "7" },
      from: "2026-12-01",
      to: "2026-12-17",
      provider: "gemini",
    })
  })

  test("a non-reseller and a non-admin cannot read usage totals", async () => {
    await expect(
      summarizeUsage({
        ctx: { user: { id: "11" } },
        bindArgsParsedInputs: ["reseller"],
        parsedInput: { from: "2026-12-01", to: "2026-12-17" },
      }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    await expect(
      summarizeUsage({
        ctx: { user: { id: "11" } },
        bindArgsParsedInputs: ["platform"],
        parsedInput: { from: "2026-12-01", to: "2026-12-17" },
      }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(mocks.summarizeUsage).not.toHaveBeenCalled()
  })

  test("the usage filters accept known providers only", () => {
    const parse = (provider: string) =>
      summarizeAiPlatformUsageSchema.safeParse({
        from: "2026-12-01",
        to: "2026-12-17",
        provider,
      }).success
    expect(parse("openai")).toBe(true)
    expect(parse("not-a-provider")).toBe(false)
    expect(
      summarizeAiPlatformUsageSchema.safeParse({
        from: "2026-12-17",
        to: "2026-12-01",
      }).success,
    ).toBe(false)
  })

  test("a non-reseller cannot list usage", async () => {
    await expect(
      listUsage({
        ctx: { user: { id: "11" } },
        bindArgsParsedInputs: ["reseller"],
        parsedInput: { from: "2026-12-01", to: "2026-12-17" },
      }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(mocks.listUsage).not.toHaveBeenCalled()
  })

  test("the usage filters refuse a reversed or over-long range", () => {
    const parse = (from: string, to: string) =>
      listAiPlatformUsageSchema.safeParse({ from, to }).success
    expect(parse("2026-12-01", "2026-12-17")).toBe(true)
    expect(parse("2026-12-17", "2026-12-01")).toBe(false)
    expect(parse("2025-01-01", "2026-12-17")).toBe(false)
  })

  test("a non-reseller cannot write, and nothing is written", async () => {
    await expect(
      saveCredential({
        ctx: { user: { id: "11" } },
        bindArgsParsedInputs: ["reseller"],
        parsedInput: { provider: "openai", apiKey: "sk" },
      }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(mocks.saveKey).not.toHaveBeenCalled()
  })

  test("the markup is converted from percent and written for the caller's tenant", async () => {
    reseller("10", "7")
    await saveMarkup({
      ctx: { user: { id: "10" } },
      bindArgsParsedInputs: ["reseller"],
      parsedInput: { markupPercent: 12.5 },
    })
    expect(mocks.setMarkup).toHaveBeenCalledWith({
      scope: { kind: "reseller", userId: "10", tenantId: "7" },
      markupBps: 1250,
    })
  })

  test("a service refusal becomes a translated 400", async () => {
    mocks.isSuperAdmin.mockResolvedValue(true)
    const { AiPlatformError } = await import(
      "@chatbotx.io/business/ai-platform/client"
    )
    mocks.saveKey.mockRejectedValue(new AiPlatformError("keyNotFound"))
    await expect(
      saveCredential({
        ctx: { user: { id: "5" } },
        bindArgsParsedInputs: ["platform"],
        parsedInput: { provider: "openai", apiKey: "sk" },
      }),
    ).rejects.toMatchObject({
      httpStatusCode: 400,
      message: "aiPlatform.errors.keyNotFound",
    })
  })
})

describe("AI Platform price lookup authorization", () => {
  const input: Parameters<Handler>[0] = {
    ctx: { user: { id: "10" } },
    bindArgsParsedInputs: ["platform"],
    parsedInput: { provider: "openai" },
  }
  test("refuses unauthorized callers before fetching prices", async () => {
    await expect(lookup(input)).rejects.toMatchObject({ httpStatusCode: 403 })
    await expect(
      lookup({ ...input, bindArgsParsedInputs: ["reseller"] }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(mocks.getPrices).not.toHaveBeenCalled()
  })
  test("admin and active reseller receive the same machine-readable preview", async () => {
    const result = {
      sourceUrl: "https://models.dev/api.json?type=all",
      models: [],
    }
    mocks.getPrices.mockResolvedValue(result)
    mocks.isSuperAdmin.mockResolvedValue(true)
    expect(await lookup(input)).toEqual(result)
    reseller("10", "7")
    expect(
      await lookup({ ...input, bindArgsParsedInputs: ["reseller"] }),
    ).toEqual(result)
    expect(mocks.getPrices).toHaveBeenCalledWith({
      provider: "openai",
      scope: { kind: "reseller", userId: "10", tenantId: "7" },
    })
  })
  test("source failures become a translated actionable error", async () => {
    mocks.isSuperAdmin.mockResolvedValue(true)
    mocks.getPrices.mockRejectedValue(new Error("upstream failed"))
    await expect(lookup(input)).rejects.toMatchObject({
      httpStatusCode: 502,
      message: "aiPlatform.priceSuggestions.loadFailed",
    })
  })
})

describe("provider deactivation authorization", () => {
  const request: Parameters<Handler>[0] = {
    ctx: { user: { id: "10" } },
    bindArgsParsedInputs: ["reseller"],
    parsedInput: {
      provider: "openai",
      expectedVersion: "a".repeat(64),
      scope: { kind: "platform" },
      userId: "20",
      tenantId: "8",
    },
  }
  test("a reseller can deactivate only its own configuration", async () => {
    reseller("10", "7")
    await deactivateProvider(request)
    expect(mocks.deactivateProvider).toHaveBeenCalledExactlyOnceWith({
      scope: { kind: "reseller", userId: "10", tenantId: "7" },
      provider: "openai",
      expectedVersion: "a".repeat(64),
    })
  })
  test("platform deactivation requires super admin", async () => {
    await expect(
      deactivateProvider({ ...request, bindArgsParsedInputs: ["platform"] }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(mocks.deactivateProvider).not.toHaveBeenCalled()
    mocks.isSuperAdmin.mockResolvedValue(true)
    await deactivateProvider({ ...request, bindArgsParsedInputs: ["platform"] })
    expect(mocks.deactivateProvider).toHaveBeenCalledExactlyOnceWith({
      scope: { kind: "platform" },
      provider: "openai",
      expectedVersion: "a".repeat(64),
    })
  })
  test("a missing, suspended or no-longer-authorized reseller is refused", async () => {
    await expect(deactivateProvider(request)).rejects.toMatchObject({
      httpStatusCode: 403,
    })
    reseller("10", "7", "suspended")
    await expect(deactivateProvider(request)).rejects.toMatchObject({
      httpStatusCode: 403,
    })
    reseller("10", "7")
    mocks.canConfigureResellerAi.mockResolvedValue(false)
    await expect(deactivateProvider(request)).rejects.toMatchObject({
      httpStatusCode: 403,
    })
    expect(mocks.deactivateProvider).not.toHaveBeenCalled()
  })
})
