import {
  type PlatformAiPricing,
  type PlatformAiProvider,
  platformAiPricingSchema,
} from "@chatbotx.io/database/partials"
import ky from "ky"
import { z } from "zod"
import {
  capabilitiesOf,
  catalogFromEntries,
  modelsOf,
  providerModelKey,
} from "./catalog"
import { aiPlatformModelService } from "./model-service"
import {
  OPENAI_PRICING_SOURCE_URL,
  OPENAI_PRICING_URL,
  parseOpenAiPriceSuggestions,
} from "./openai-price-source"
import { priceToMicroUsd, readPriceSource } from "./price-source-utils"
import type { PlatformAiPriceSuggestions } from "./price-suggestion-types"
import { type PricingBlock, pricingBlock } from "./pricing-policy"
import { normalizeAIModelId } from "./provider-model-id"
import type { AiPlatformScope, PlatformAiCatalog } from "./types"

const SOURCE_URL = "https://models.dev/api.json?type=all"
const sourceProviders = {
  openai: "openai",
  gemini: "google",
  claude: "anthropic",
  deepseek: "deepseek",
} as const satisfies Record<PlatformAiProvider, string>

const providerPricingUrls = {
  openai: OPENAI_PRICING_URL,
  gemini: "https://ai.google.dev/gemini-api/docs/pricing",
  claude: "https://platform.claude.com/docs/en/about-claude/pricing",
  deepseek: "https://api-docs.deepseek.com/quick_start/pricing/",
} as const satisfies Record<PlatformAiProvider, string>

function quoteModelId(provider: PlatformAiProvider, id: string) {
  try {
    return normalizeAIModelId(provider, id)
  } catch {
    return ""
  }
}
function priceConditions(
  provider: PlatformAiProvider,
  id: string,
): PlatformAiPriceSuggestions["models"][number]["conditions"] {
  switch (`${provider}/${id}`) {
    case "openai/gpt-5.4":
      return ["longContext"]
    case "gemini/gemini-3.5-flash":
    case "gemini/gemini-3.6-flash":
      return ["flash"]
    case "deepseek/deepseek-flash":
      return ["peak"]
    case "claude/claude-sonnet-4-6":
    case "claude/claude-haiku-4-5-20251001":
      return ["cache"]
    default:
      return []
  }
}
const amount = z.number().finite().nonnegative()
const sourceModelSchema = z.object({
  type: z.string().optional(),
  cost: z
    .object({
      input: amount,
      output: amount.optional(),
      tiers: z.array(z.unknown()).optional(),
      context_over_200k: z.unknown().optional(),
    })
    .optional(),
})

/**
 * Public reference data, fetched on demand without credentials. Only exact
 * provider/model matches with compatible token units are eligible. Image and
 * speech per-call prices cannot be inferred from per-token/minute pricing.
 */
export const aiPlatformPriceSuggestionService = {
  async getPrices({
    scope,
    provider,
    modelOverrides: draftOverrides = {},
  }: {
    /** The owner's models; only those of `provider` are looked up. */
    scope: AiPlatformScope
    provider: PlatformAiProvider
    /** Names and keys typed but not saved yet; they win over the saved ones. */
    modelOverrides?: Record<string, { name: string; key: string }>
  }): Promise<PlatformAiPriceSuggestions> {
    const entries = await aiPlatformModelService.listForScope(scope)
    const providerEntries = entries.filter(
      (entry) => entry.provider === provider,
    )
    const catalog = catalogFromEntries(providerEntries)
    const modelEntries = providerEntries.map((entry) => ({
      model: entry.model,
      providerModel: quoteModelId(
        provider,
        draftOverrides[entry.model]?.key ?? entry.providerModel,
      ),
    }))
    const lookupCatalog = {
      ...catalog,
      [provider]: Object.fromEntries(
        Object.entries(catalog[provider]).map(([capability, models]) => [
          capability,
          models?.map((model) => providerModelKey(modelEntries, model)),
        ]),
      ),
    } as PlatformAiCatalog
    const remap = (models: PlatformAiPriceSuggestions["models"]) => {
      const byKey = new Map(models.map((model) => [model.model, model]))
      return modelsOf(catalog, provider).map((model) => {
        const resolvedModel = providerModelKey(modelEntries, model)
        const quote = byKey.get(resolvedModel)
        const pricing = quote?.pricing ?? null
        const capabilities = capabilitiesOf(catalog, provider, model)
        let blockedReason: PricingBlock | undefined
        if (
          !resolvedModel ||
          (provider === "gemini" && resolvedModel === "gemini-3.5-flash") ||
          (provider === "deepseek" && resolvedModel === "deepseek-flash")
        ) {
          blockedReason = "modelReview"
        } else if (pricing) {
          blockedReason = pricingBlock(
            { provider, providerModel: resolvedModel, capabilities },
            pricing,
          )
        }
        const conditions = priceConditions(provider, resolvedModel)
        return {
          ...quote,
          model,
          resolvedModel,
          blockedReason,
          conditions,
          effectiveFrom:
            resolvedModel === "gemini-3.6-flash" &&
            new Date() >= new Date("2027-01-01")
              ? "2027-01-01"
              : undefined,
          unit: pricing?.type,
          pricing: blockedReason ? null : pricing,
          tiered: quote?.tiered ?? false,
        }
      })
    }
    const sourceUrl =
      provider === "openai" ? OPENAI_PRICING_SOURCE_URL : SOURCE_URL
    const response = await ky.get(sourceUrl, {
      retry: 0,
      timeout: false,
      throwHttpErrors: false,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    })
    const age = response.headers.get("age")
    if (
      age !== null &&
      (!Number.isFinite(Number(age)) || Number(age) > 86_400)
    ) {
      throw new Error("AI pricing source expired")
    }
    const document = await readPriceSource(response)
    if (provider === "openai") {
      return {
        sourceUrl: OPENAI_PRICING_URL,
        sourceName: "OpenAI",
        providerPricingUrl: OPENAI_PRICING_URL,
        fetchedAt: new Date().toISOString(),
        models: remap(parseOpenAiPriceSuggestions(document, lookupCatalog)),
      }
    }
    const source = z.record(z.string(), z.unknown()).parse(JSON.parse(document))
    const entry = z
      .object({ models: z.record(z.string(), z.unknown()) })
      .parse(source[sourceProviders[provider]])

    return {
      sourceUrl: SOURCE_URL,
      sourceName: "models.dev",
      providerPricingUrl: providerPricingUrls[provider],
      fetchedAt: new Date().toISOString(),
      models: remap(
        modelsOf(lookupCatalog, provider).map((model) => {
          const capabilities = capabilitiesOf(lookupCatalog, provider, model)
          const parsed = sourceModelSchema.safeParse(entry.models[model])
          const data = parsed.success ? parsed.data : undefined
          const cost = data?.cost
          const embedding = capabilities.includes("embedding")
          const compatible = embedding
            ? data?.type === "embedding"
            : (capabilities.includes("chat") &&
                (!data?.type || data.type === "chat")) ||
              (capabilities.some(
                (capability) =>
                  capability === "imageGenerate" || capability === "imageEdit",
              ) &&
                data?.type === "image")
          const input = cost ? priceToMicroUsd(cost.input) : undefined
          const output =
            cost?.output === undefined
              ? undefined
              : priceToMicroUsd(cost.output)
          let pricing: PlatformAiPricing | null = null
          if (compatible && input !== undefined) {
            const candidate = embedding
              ? { type: "embedding", inputMicroUsdPer1M: input }
              : {
                  type: "token",
                  inputMicroUsdPer1M: input,
                  outputMicroUsdPer1M: output,
                }
            const validated = platformAiPricingSchema.safeParse(candidate)
            if (validated.success) {
              pricing = validated.data
            }
          }
          return {
            model,
            pricing,
            tiered: Boolean(cost?.tiers?.length || cost?.context_over_200k),
          }
        }),
      ),
    }
  },
}
