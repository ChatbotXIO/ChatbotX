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
  getCurrentUser: vi.fn(),
  isSuperAdmin: vi.fn(),
  findByOwner: vi.fn(),
  listUsage: vi.fn(),
  summarizeUsage: vi.fn(),
  saveKey: vi.fn(),
  setMarkup: vi.fn(),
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
}))
vi.mock("@chatbotx.io/business/ai-platform", async () => {
  const types = await import("@chatbotx.io/business/ai-platform/client")
  return {
    ...types,
    tenantOfScope: (scope: { kind: string; tenantId?: string }) =>
      scope.kind === "platform" ? "1" : scope.tenantId,
    aiPlatformUsageService: {
      listForScope: mocks.listUsage,
      summarizeForScope: mocks.summarizeUsage,
    },
    aiPlatformCredentialService: {
      saveKey: mocks.saveKey,
      setMarkup: mocks.setMarkup,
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

const { resolveAiPlatformScope, requireAiPlatformScope } = await import(
  "../src/features/ai-platform/scope"
)

type Handler = (props: {
  ctx: { user: { id: string } }
  bindArgsParsedInputs: ["platform" | "reseller"]
  parsedInput: Record<string, unknown>
}) => Promise<unknown>

const saveMarkup = (
  await import("../src/features/ai-platform/actions/save-markup.action")
).saveAiPlatformMarkupAction as unknown as Handler
const saveCredential = (
  await import("../src/features/ai-platform/actions/save-credential.action")
).saveAiPlatformCredentialAction as unknown as Handler

const listUsage = (
  await import("../src/features/ai-platform/actions/list-usage.action")
).listAiPlatformUsageAction as unknown as Handler
const summarizeUsage = (
  await import("../src/features/ai-platform/actions/summarize-usage.action")
).summarizeAiPlatformUsageAction as unknown as Handler
const { listAiPlatformUsageSchema, summarizeAiPlatformUsageSchema } =
  await import("../src/features/ai-platform/schema/action")

const reseller = (id: string, tenantId: string, status = "active") =>
  mocks.findByOwner.mockImplementation(async (ownerId: string) =>
    ownerId === id ? { id: tenantId, status } : undefined,
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.cloud = true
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
