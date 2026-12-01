import { z } from "zod"
import type { AiPlatformCredentialKind } from "./platform-ai-credential"

/**
 * What a platform-key model is used for. The billing key is
 * provider + model + capability: one model can cost differently per use.
 * Stored as `text` + CHECK (`PlatformAiModelPolicy_capability_check`), not a
 * PG enum, so adding one only edits the CHECK. Keep both in sync.
 */
export const platformAiCapabilities = z.enum([
  "chat",
  "imageGenerate",
  "imageEdit",
  "speechToText",
  "textToSpeech",
  "embedding",
  "routerEvaluation",
  "imageSegment",
])
export type PlatformAiCapability = z.infer<typeof platformAiCapabilities>

/**
 * The only capability whose deduction may be `0` (enabled, free): embedding
 * runs one provider request per chunk, so a minimum of 1 would charge a file
 * hundreds of bot messages. Mirrors the DB CHECK
 * `PlatformAiModelPolicy_deduction_check`.
 */
export const minDeductionMessagesFor = (
  capability: PlatformAiCapability,
): number => (capability === "embedding" ? 0 : 1)

/** Upper bound so a typo cannot drain a quota in one call. */
export const PLATFORM_AI_MAX_DEDUCTION_MESSAGES = 1_000_000

/** A model ID as stored on a policy row (manual TypeSafe IDs included). */
export const platformAiPolicyModelIdSchema = z.string().trim().min(1).max(256)

/** One policy row as the admin editor sends it (provider comes from the credential). */
export const platformAiPolicyRowSchema = z
  .object({
    model: platformAiPolicyModelIdSchema,
    capability: platformAiCapabilities,
    deductionMessages: z
      .number()
      .int()
      .min(0)
      .max(PLATFORM_AI_MAX_DEDUCTION_MESSAGES),
  })
  .superRefine((row, ctx) => {
    if (row.deductionMessages < minDeductionMessagesFor(row.capability)) {
      ctx.addIssue({
        code: "custom",
        path: ["deductionMessages"],
        message: `Must be at least ${minDeductionMessagesFor(row.capability)} for ${row.capability}`,
      })
    }
  })
export type PlatformAiPolicyRow = z.infer<typeof platformAiPolicyRowSchema>

/** The whole policy of one credential; replaced atomically on save. */
export const platformAiPolicyRowsSchema = z
  .array(platformAiPolicyRowSchema)
  .max(500)
  .superRefine((rows, ctx) => {
    const seen = new Set<string>()
    rows.forEach((row, index) => {
      const key = `${row.model}\u0000${row.capability}`
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "model"],
          message: "Duplicate model and capability",
        })
      }
      seen.add(key)
    })
  })

/**
 * The capability a key must serve to be turned on: an AI Agent key needs a
 * chat model (a workspace connects it by model), an AI Router key needs a
 * router-evaluation model. Image, audio and embedding rows are optional.
 */
export const requiredPlatformAiCapabilityFor = (
  kind: AiPlatformCredentialKind,
): PlatformAiCapability => (kind === "router" ? "routerEvaluation" : "chat")

/** Whether a policy serves the capability a key of this kind needs to be on. */
export const hasRequiredPlatformAiCapability = (
  kind: AiPlatformCredentialKind,
  rows: readonly Pick<PlatformAiPolicyRow, "capability">[],
): boolean => {
  const required = requiredPlatformAiCapabilityFor(kind)
  return rows.some((row) => row.capability === required)
}

/** One model a workspace may use on the platform key (public, no secret). */
export const platformAiAvailableModelSchema = z
  .object({
    model: z.string().describe("Provider model ID."),
    capability: platformAiCapabilities.describe(
      "What the model is enabled for: chat, imageGenerate, imageEdit, speechToText, textToSpeech, embedding, routerEvaluation or imageSegment.",
    ),
    deductionMessages: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Bot messages deducted from the workspace owner's quota per provider call, whatever its length.",
      ),
  })
  .strict()
