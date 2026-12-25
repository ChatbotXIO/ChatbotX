import { z } from "zod"

/**
 * AI Platform: workspaces use AI through a key held by ChatbotX (root tenant)
 * or by their reseller, and pay in AI credits.
 *
 * Shared, I/O-free shapes for `PlatformAiProvider`, `PlatformAiUsageDaily`
 * and `Tenant.aiCreditMarkupBps`.
 */

/** Providers a tenant can hold an AI Platform key for. */
export const platformAiProviders = z.enum([
  "openai",
  "gemini",
  "claude",
  "deepseek",
])
export type PlatformAiProvider = z.infer<typeof platformAiProviders>

export const PLATFORM_AI_CALL_TIMEOUT_MS = 10 * 60_000

/** Positive SQL numeric balance. The Redis gate and locked quota check use the same tiers. */

export function platformAiConcurrencyLimit(remaining: string) {
  const whole = BigInt(remaining.split(".")[0])
  if (whole >= 1000n) {
    return 20
  }
  return whole >= 100n ? 5 : 1
}

export const platformAiChargeStatuses = z.enum(["pending", "settled", "failed"])
export type PlatformAiChargeStatus = z.infer<typeof platformAiChargeStatuses>

/** Deliberately excludes prompts, output, credentials and raw provider bodies. */
export const platformAiChargeUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  audioDurationMs: z.number().int().nonnegative().optional(),
  cacheRead: z.number().int().nonnegative().optional(),
  cacheWrite: z.number().int().nonnegative().optional(),
  cacheWrite5m: z.number().int().nonnegative().optional(),
  cacheWrite1h: z.number().int().nonnegative().optional(),
  responseModel: z.string().max(512).optional(),
})
export type PlatformAiChargeUsage = z.infer<typeof platformAiChargeUsageSchema>

/**
 * Providers whose AI Platform key can embed AI files. The rule lives here, not
 * in the model catalog, because callers without a catalog (the template
 * adapter in `business`) need it too.
 */
export const platformAiEmbeddingProviders = [
  "openai",
  "gemini",
] as const satisfies readonly PlatformAiProvider[]
export type PlatformAiEmbeddingProvider =
  (typeof platformAiEmbeddingProviders)[number]

export const isPlatformAiEmbeddingProvider = (
  provider: PlatformAiProvider,
): provider is PlatformAiEmbeddingProvider =>
  (platformAiEmbeddingProviders as readonly PlatformAiProvider[]).includes(
    provider,
  )

/**
 * The model each embedding provider embeds AI files with, on a workspace's
 * own key and on the AI Platform alike (`platformAiCatalog.*.embedding` lists
 * exactly this model), so both share one `embeddingModelKey` and switching
 * between them never needs re-processing.
 */
export const embeddingModelOf = {
  openai: "text-embedding-ada-002",
  gemini: "gemini-embedding-001",
} as const satisfies Record<PlatformAiEmbeddingProvider, string>

/**
 * The fingerprint stored in `AIFile.embeddingModelKey` /
 * `AIConversationSource.embeddingModelKey`: which model produced a file's
 * vectors. Vectors of different models are not comparable, so a search only
 * reads files with the query's key (or NULL, embedded before the column).
 */
export const embeddingModelKey = (provider: string, model: string): string =>
  `${provider}:${model}`

/** Markup in basis points: 3000 = 30%. Mirrors the `Tenant` CHECK. */
export const AI_CREDIT_MARKUP_BPS_DEFAULT = 3000
export const AI_CREDIT_MARKUP_BPS_MAX = 100_000
export const aiCreditMarkupBpsSchema = z
  .number()
  .int()
  .min(0)
  .max(AI_CREDIT_MARKUP_BPS_MAX)

/** Most models one credential may list. */
export const PLATFORM_AI_MODELS_MAX = 200

/**
 * Upper bounds for a cost price, in micro-USD (1 USD = 1_000_000). They only
 * stop a typo (an extra few zeros) from charging absurd amounts:
 * $10,000 per 1M tokens and $1,000 per call.
 */
export const PLATFORM_AI_MAX_MICRO_USD_PER_1M = 10_000_000_000
export const PLATFORM_AI_MAX_MICRO_USD_PER_CALL = 1_000_000_000

const microUsdPer1MSchema = z
  .number()
  .int()
  .min(0)
  .max(PLATFORM_AI_MAX_MICRO_USD_PER_1M)

/**
 * The provider's COST price of one model, in integer micro-USD. The amount a
 * workspace is charged is this cost plus the tenant's markup
 * (`Tenant.aiCreditMarkupBps`), converted at 1 credit = $0.001.
 */
export const platformAiPricingSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("token"),
      inputMicroUsdPer1M: microUsdPer1MSchema,
      outputMicroUsdPer1M: microUsdPer1MSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("embedding"),
      inputMicroUsdPer1M: microUsdPer1MSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("perMinute"),
      microUsdPerMinute: z
        .number()
        .int()
        .min(0)
        .max(PLATFORM_AI_MAX_MICRO_USD_PER_CALL),
    })
    .strict(),
  z
    .object({
      type: z.literal("perCall"),
      microUsdPerCall: z
        .number()
        .int()
        .min(0)
        .max(PLATFORM_AI_MAX_MICRO_USD_PER_CALL),
    })
    .strict(),
])
export type PlatformAiPricing = z.infer<typeof platformAiPricingSchema>
export type PlatformAiPricingType = PlatformAiPricing["type"]

export const platformAiModelSchema = z
  .object({
    model: z.string().trim().min(1).max(200),
    pricing: platformAiPricingSchema,
  })
  .strict()
export type PlatformAiModel = z.infer<typeof platformAiModelSchema>

/** `PlatformAiModel.pricing` values grouped by enablement for the API. */
export const platformAiModelsSchema = z
  .array(platformAiModelSchema)
  .max(PLATFORM_AI_MODELS_MAX)
  .superRefine((models, ctx) => {
    const seen = new Set<string>()
    for (const [index, { model }] of models.entries()) {
      if (seen.has(model)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate model: ${model}`,
          path: [index, "model"],
        })
      }
      seen.add(model)
    }
  })
export type PlatformAiModels = z.infer<typeof platformAiModelsSchema>

/** What a model can do. A model may list several. */
export const platformAiCapabilities = z.enum([
  "chat",
  "imageInput",
  "fileInput",
  "imageGenerate",
  "imageEdit",
  "speechToText",
  "textToSpeech",
  "embedding",
])
export type PlatformAiCapability = z.infer<typeof platformAiCapabilities>

/** The id an owner's model is known by: stable, referenced by flow steps and usage. */
export const platformAiModelIdSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9./:_-]{0,199}$/)

/** The key sent to the provider's API; editable, unlike the model id. */
export const platformAiProviderModelSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9./:_-]{0,199}$/)

export const platformAiModelNameSchema = z.string().trim().min(1).max(120)

/** Editable identity of a listed model. The selection id stays stable. */
export const platformAiModelEditSchema = z.object({
  model: platformAiModelIdSchema,
  name: platformAiModelNameSchema,
  providerModel: platformAiProviderModelSchema,
})

/**
 * `PlatformAiProvider.defaultModels`: the model an admin picked as the
 * default of a capability (`chat`, `embedding`, ...). Keys are capabilities of
 * the business catalog; the service validates them against it.
 */
export const platformAiDefaultModelsSchema = z.record(
  z.string().min(1).max(40),
  z.string().trim().min(1).max(200),
)
export type PlatformAiDefaultModels = z.infer<
  typeof platformAiDefaultModelsSchema
>

/**
 * The only plaintext shape the decrypted `PlatformAiProvider.secret` may
 * parse to. The column itself stores a `CredentialEncrypted` blob.
 */
export const platformAiCredentialSecretSchema = z
  .object({ apiKey: z.string().trim().min(1) })
  .strict()
export type PlatformAiCredentialSecret = z.infer<
  typeof platformAiCredentialSecretSchema
>

/**
 * AAD binding an encrypted `secret` to its owner and provider. Distinct from
 * `credentialAadFor` so a `PlatformCredential` ciphertext can never be
 * replayed into this table (or the other way round). `userId` NULL = the root
 * tenant's (ChatbotX) key; otherwise the reseller's.
 */
export const platformAiCredentialAadFor = ({
  userId,
  provider,
}: {
  userId: string | null
  provider: PlatformAiProvider
}): string =>
  userId === null ? `platform-ai:${provider}` : `user-ai:${userId}:${provider}`
