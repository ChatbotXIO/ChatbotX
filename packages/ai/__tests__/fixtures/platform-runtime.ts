import type { PlatformAiCatalog } from "@chatbotx.io/business/ai-platform/client"
import type {
  PlatformAiPricing,
  PlatformAiProvider,
} from "@chatbotx.io/database/partials"
import { vi } from "vitest"

const resolvePlatformGrant = vi.hoisted(() => vi.fn())

export { resolvePlatformGrant }

vi.mock("@chatbotx.io/business/ai-platform/runtime", async () => {
  const client = await import("@chatbotx.io/business/ai-platform/client")
  return {
    ...client,
    resolvePlatformGrant,
    aiPlatformChargeService: { forModel: () => billing() },
  }
})

export const billing = () => {
  const assertCanStart = vi.fn().mockResolvedValue(undefined)
  const charge = vi.fn().mockResolvedValue(undefined)
  const complete = vi.fn(
    async (
      result: import("@chatbotx.io/business/ai-platform/runtime").PlatformCallResult,
    ) => {
      if (result.providerOutcome === "completed") {
        await charge(result.usage)
      }
    },
  )
  return {
    assertCanStart,
    charge,
    complete,
    begin: async () => {
      await assertCanStart()
      return { callId: "test", complete }
    },
  }
}

export const grantFor =
  (catalog: PlatformAiCatalog, pricing: PlatformAiPricing) =>
  (provider: PlatformAiProvider, models: string[]) => {
    const value = {
      workspaceId: "ws-1",
      ownerId: "a",
      tenantId: "1",
      provider,
      markupBps: 3000,
      free: false,
      models: models.map((model) => ({ model, pricing })),
      modelEntries: [],
      defaultModels: {},
      catalog,
    }
    Object.defineProperty(value, "apiKey", { value: "sk-test" })
    return value
  }
