import {
  AI_CREDIT_MARKUP_BPS_MAX,
  PLATFORM_AI_MODELS_MAX,
  platformAiCapabilities,
  platformAiChargeStatuses,
  platformAiDefaultModelsSchema,
  platformAiModelEditSchema,
  platformAiModelIdSchema,
  platformAiModelsSchema,
  platformAiProviders,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

/**
 * Whose AI Platform configuration a screen manages. Only the kind travels
 * from the client; the server derives the owner and tenant from the session
 * (`resolveAiPlatformScope`), never from input.
 */
export const aiPlatformScopeKinds = z.enum(["platform", "reseller"])
export type AiPlatformScopeKind = z.infer<typeof aiPlatformScopeKinds>

export const aiPlatformProviderInputSchema = z.object({
  provider: platformAiProviders,
})

export const saveAiPlatformCredentialSchema = z.object({
  provider: platformAiProviders,
  apiKey: z.string().trim().min(1).max(500),
})
export type SaveAiPlatformCredentialInput = z.infer<
  typeof saveAiPlatformCredentialSchema
>

export const deactivateAiPlatformProviderSchema =
  aiPlatformProviderInputSchema.extend({
    expectedVersion: z.string().length(64),
  })

export const removeAiPlatformKeySchema = aiPlatformProviderInputSchema.extend({
  expectedActive: z.boolean(),
  expectedVersion: z.string().length(64),
})
export const saveAiPlatformModelsSchema = z.object({
  expectedVersion: z.string().length(64),
  provider: platformAiProviders,
  models: platformAiModelsSchema,
  /** Prices of models that are switched off. */
  disabledModels: platformAiModelsSchema.default([]),
  /** The default model chosen per capability. */
  defaultModels: platformAiDefaultModelsSchema.default({}),
  /** New name and provider key of listed models. */
  edits: z
    .array(platformAiModelEditSchema)
    .max(PLATFORM_AI_MODELS_MAX)
    .default([]),
  /** Model ids in display order. */
  order: z
    .array(platformAiModelIdSchema)
    .max(PLATFORM_AI_MODELS_MAX)
    .default([]),
  /** Models to delete from the list. */
  removedModels: z
    .array(platformAiModelIdSchema)
    .max(PLATFORM_AI_MODELS_MAX)
    .default([]),
})

/** Adds models the admin picked from the suggestions (ids only: the server owns the list). */
export const addAiPlatformSuggestedModelsSchema = z.object({
  provider: platformAiProviders,
  models: z.array(platformAiModelIdSchema).min(1).max(PLATFORM_AI_MODELS_MAX),
})

/** Adds one model typed by hand. Embedding models come from the suggestions only. */
export const addAiPlatformModelSchema = platformAiModelEditSchema.extend({
  provider: platformAiProviders,
  capabilities: z
    .array(platformAiCapabilities.exclude(["embedding"]))
    .min(1)
    .max(7),
})

/** Markup as the admin types it: a percentage with up to 2 decimals (30 = 30%). */
export const AI_CREDIT_MARKUP_PERCENT_MAX = AI_CREDIT_MARKUP_BPS_MAX / 100
export const saveAiPlatformMarkupSchema = z.object({
  markupPercent: z
    .number()
    .min(0)
    .max(AI_CREDIT_MARKUP_PERCENT_MAX)
    .multipleOf(0.01),
})
/** Percent → basis points (30 → 3000). */
export const markupPercentToBps = (percent: number): number =>
  Math.round(percent * 100)
export type SaveAiPlatformMarkupInput = z.infer<
  typeof saveAiPlatformMarkupSchema
>

// ISO permits year zero, but PostgreSQL dates do not.
const usageDaySchema = z.iso.date().refine((day) => !day.startsWith("0000-"))
const USAGE_RANGE_MAX_DAYS = 400
const DAY_MS = 24 * 60 * 60 * 1000

const usageRangeIsValid = ({ from, to }: { from: string; to: string }) => {
  const span = Date.parse(to) - Date.parse(from)
  return span >= 0 && span <= USAGE_RANGE_MAX_DAYS * DAY_MS
}
const usageRangeError = { path: ["to"], message: "Invalid date range" }

/** Filters of the Usage page. Days are `YYYY-MM-DD` (UTC), both inclusive. */
const aiPlatformUsageFilterShape = {
  from: usageDaySchema,
  to: usageDaySchema,
  ownerEmail: z.email().trim().toLowerCase().optional(),
  workspaceId: z
    .string()
    .trim()
    .regex(/^\d{1,19}$/)
    .optional(),
  provider: platformAiProviders.optional(),
  model: z.string().trim().min(1).max(255).optional(),
}

/** The Usage totals: the list's filters, no cursor. */
export const summarizeAiPlatformUsageSchema = z
  .object(aiPlatformUsageFilterShape)
  .refine(usageRangeIsValid, usageRangeError)
export type SummarizeAiPlatformUsageInput = z.infer<
  typeof summarizeAiPlatformUsageSchema
>

/** One page of Usage rows: the filters plus the keyset cursor. */
export const listAiPlatformUsageSchema = z
  .object({
    ...aiPlatformUsageFilterShape,
    cursor: z
      .object({
        day: usageDaySchema,
        ownerId: z.string().regex(/^\d{1,19}$/),
        workspaceId: z.string().regex(/^\d{1,19}$/),
        provider: z.string().max(50),
        model: z.string().max(255),
      })
      .optional(),
  })
  .refine(usageRangeIsValid, usageRangeError)
export type ListAiPlatformUsageInput = z.infer<typeof listAiPlatformUsageSchema>

const transactionId = z.string().trim().min(1).max(512)
export const findAiPlatformTransactionSchema = z.object({
  callId: transactionId,
})
const transactionFilterShape = {
  ...aiPlatformUsageFilterShape,
  status: platformAiChargeStatuses.optional(),
  feature: z.string().trim().min(1).max(255).optional(),
  free: z.boolean().optional(),
}

export const summarizeAiPlatformTransactionsSchema = z
  .object(transactionFilterShape)
  .refine(usageRangeIsValid, usageRangeError)
export type SummarizeAiPlatformTransactionsInput = z.infer<
  typeof summarizeAiPlatformTransactionsSchema
>

export const listAiPlatformTransactionsSchema = z
  .object({
    ...transactionFilterShape,
    cursor: z
      .object({
        createdAt: z.iso.datetime(),
        callId: transactionId,
      })
      .optional(),
  })
  .refine(usageRangeIsValid, usageRangeError)
export type ListAiPlatformTransactionsInput = z.infer<
  typeof listAiPlatformTransactionsSchema
>
