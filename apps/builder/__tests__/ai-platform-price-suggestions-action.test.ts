// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isSuperAdmin: vi.fn(),
  findByOwner: vi.fn(),
  getPrices: vi.fn(),
  listForScope: vi.fn(),
}))
vi.mock("server-only", () => ({}))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("@/lib/auth/utils", () => ({ getCurrentUser: vi.fn() }))
vi.mock("next/navigation", () => ({ notFound: vi.fn() }))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@chatbotx.io/business", () => ({
  isSuperAdmin: mocks.isSuperAdmin,
  tenantService: { findByOwner: mocks.findByOwner },
}))
vi.mock("@chatbotx.io/business/ai-platform", () => ({
  aiPlatformModelService: { listForScope: mocks.listForScope },
  aiPlatformPriceSuggestionService: { getPrices: mocks.getPrices },
}))
vi.mock("@/lib/safe-action", () => ({
  authActionClient: {
    bindArgsSchemas: () => ({
      inputSchema: () => ({ action: (handler: unknown) => handler }),
    }),
  },
}))

const { suggestAiPlatformPricesAction } = await import(
  "../src/features/ai-platform/actions/suggest-prices.action"
)
const lookup = suggestAiPlatformPricesAction as unknown as (input: {
  ctx: { user: { id: string } }
  bindArgsParsedInputs: ["platform" | "reseller"]
  parsedInput: { provider: "openai" }
}) => Promise<unknown>
const input = {
  ctx: { user: { id: "10" } },
  bindArgsParsedInputs: ["platform"] as ["platform" | "reseller"],
  parsedInput: { provider: "openai" as const },
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.isSuperAdmin.mockResolvedValue(false)
  mocks.listForScope.mockResolvedValue([])
})

describe("AI Platform price lookup authorization", () => {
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
    mocks.findByOwner.mockResolvedValue({ id: "7", status: "active" })
    expect(
      await lookup({ ...input, bindArgsParsedInputs: ["reseller"] }),
    ).toEqual(result)
    expect(mocks.getPrices).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "openai" }),
    )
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
