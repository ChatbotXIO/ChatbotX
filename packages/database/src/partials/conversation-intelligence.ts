import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { type AIAgentModelConfig, aiAgentModelConfig } from "./ai"

export function intelligenceModelKey(model: AIAgentModelConfig) {
  if ("integrationId" in model) {
    return `openaiCompatible-${model.integrationId}`
  }
  return "kind" in model ? model.kind : model.provider
}
/** The seven idle delays offered: 5 minutes to 1 hour. */
export const intelligenceIdleSeconds = [
  300, 600, 900, 1200, 1800, 2700, 3600,
] as const
export const intelligenceReasoning = z.enum(["none", "low", "medium", "high"])
export const intelligenceJobState = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "disabled",
  "invalidated",
])
export const intelligenceOutcome = z.enum([
  "RESOLVED",
  "PARTIALLY_RESOLVED",
  "UNRESOLVED",
  "WAITING_CUSTOMER",
  "WAITING_BUSINESS",
  "ABANDONED",
  "UNKNOWN",
])
export const intelligencePriority = z.enum([
  "URGENT",
  "HIGH",
  "MEDIUM",
  "LOW",
  "NONE",
])
/** The priorities a conversation needs attention at (everything but NONE). */
export const intelligenceAttentionPriorities = [
  "URGENT",
  "HIGH",
  "MEDIUM",
  "LOW",
] as const satisfies readonly z.infer<typeof intelligencePriority>[]
/** ConversationEpisode.attentionPriority for an analysis of this priority. */
export function attentionPriorityOf(
  priority: z.infer<typeof intelligencePriority> | null | undefined,
) {
  return priority && priority !== "NONE" ? priority : null
}
export const intelligenceReason = z.enum([
  "disabled",
  "empty",
  "sourceUnavailable",
  "modelUnavailable",
  "quotaExceeded",
  "attemptBudgetExhausted",
  "dailyLimit",
  "invalidOutput",
  "providerError",
  "recoveryPending",
  "conflict",
])
export const intelligenceSettingsInput = z.strictObject({
  expectedVersion: z
    .number()
    .int()
    .nonnegative()
    .describe(
      "Version returned by conversationIntelligence.getSettings; zero before the first save.",
    ),
  enabled: z
    .boolean()
    .describe("Enable future eligible messages only; never backfill history."),
  idleSeconds: z
    .number()
    .int()
    .refine((value) =>
      intelligenceIdleSeconds.some((option) => option === value),
    )
    .describe(
      "Idle delay in seconds; one of the 7 supported values from 300 to 3600.",
    ),
  intents: z
    .array(z.string().trim().min(1).max(80))
    .max(50)
    .describe(
      "Optional natural-language examples; empty uses the versioned defaults.",
    ),
  orderedModels: z
    .array(aiAgentModelConfig)
    .max(20)
    .describe(
      "Model overrides for connected providers. AI Platform is first when available, then connected providers in catalog order. At most three attempts. A maximum of 20 entries includes Platform.",
    ),
  reasoning: intelligenceReasoning.describe(
    "Reasoning effort where supported by the selected model.",
  ),
})
export type IntelligenceSettingsInput = z.infer<
  typeof intelligenceSettingsInput
>

/** Internal provenance; never accept it from a public message request. */
export const intelligenceAcceptance = z.strictObject({
  acceptedAt: z.iso.datetime(),
  sourceSentAt: z.iso.datetime().nullable(),
  origin: z.enum(["live", "import", "replay"]),
})
/** Who sent an analysed message, as the model sees it. */
export const intelligenceSourceRole = z.enum(["customer", "agent", "bot"])
export const intelligenceSource = z.strictObject({
  id: zodBigintAsString(),
  createdAt: z.iso.datetime(),
  acceptedAt: z.iso.datetime(),
  hash: z.string().min(1).max(128),
  // An episode with no customer message is never analysed (a broadcast nobody answered).
  role: intelligenceSourceRole,
})
export type IntelligenceSource = z.infer<typeof intelligenceSource>
export const intelligenceCoverage = z.strictObject({
  eligible: z.number().int().nonnegative(),
  included: z.number().int().nonnegative(),
  omitted: z.number().int().nonnegative(),
  partial: z.boolean(),
})
const refs = z.array(z.string().min(1).max(20)).min(1).max(20)
/** All fields required for strict structured-output providers. No tools. */
export const intelligenceOutput = z.strictObject({
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(6000),
  outcome: intelligenceOutcome,
  priority: intelligencePriority,
  nextAction: z.string().max(2000).nullable(),
  refs,
  intents: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(120),
        description: z.string().max(1000),
        outcome: intelligenceOutcome,
        refs,
      }),
    )
    .max(30),
})
export type IntelligenceOutput = z.infer<typeof intelligenceOutput>
export const intelligenceLease = z.strictObject({
  id: z.string(),
  until: z.iso.datetime(),
  sourceRevision: z.number().int(),
  settingsVersion: z.number().int(),
  attempt: z.number().int(),
  origin: z.enum(["automatic", "manual"]),
  language: z.string(),
})
export type IntelligenceLease = z.infer<typeof intelligenceLease>
export const intelligenceManualRequest = z.strictObject({
  at: z.iso.datetime(),
  actor: z.string().max(100),
  sourceRevision: z.number().int(),
  settingsVersion: z.number().int(),
})
export type IntelligenceManualRequest = z.infer<
  typeof intelligenceManualRequest
>
export const intelligenceAnalysisRequest = z.strictObject({
  episodeId: zodBigintAsString().describe(
    "Current episode id from conversationIntelligence.get.",
  ),
  expectedSourceRevision: z
    .number()
    .int()
    .positive()
    .describe(
      "Current sourceRevision from conversationIntelligence.get; rejects stale previews.",
    ),
  expectedSettingsVersion: z
    .number()
    .int()
    .positive()
    .describe(
      "Current settingsVersion from conversationIntelligence.get; rejects stale previews.",
    ),
})
export type IntelligenceAnalysisRequest = z.infer<
  typeof intelligenceAnalysisRequest
>

export function publicMessageAttributes(
  attributes: Record<string, unknown> | null,
) {
  if (!attributes) {
    return attributes
  }
  const { _conversationIntelligence, ...publicAttributes } = attributes
  return publicAttributes
}

export const intelligenceDefaultExamples = [
  "service_inquiry",
  "product_inquiry",
  "pricing_inquiry",
  "availability_inquiry",
  "booking_request",
  "order_request",
  "support_request",
  "complaint",
  "billing_issue",
  "payment_issue",
  "cancellation_request",
  "refund_request",
  "rescheduling_request",
  "account_update",
  "follow_up",
  "general_information",
  "sales_opportunity",
  "feedback",
  "other",
  "unclear",
] as const

/** Identifier fields whose values are never prose, so markers are never stripped from them. */
const referenceFreeKeys = new Set([
  "refs",
  "key",
  "businessKey",
  "code",
  "criterionKey",
])
// A citation such as "[m1]", "[m1, m3]" or one the model cut short ("[m3").
const referenceMarker = /\s*\[\s*m\d+(?:\s*[,;]\s*m\d+)*\s*(?:\]|[,;]?\s*$)/gi
/**
 * Ids cited mid-sentence after a locating word: "hỏi giá ở m1 và nhắc lại ở m3,
 * m4" / "asked in m2 and m5". Only after such a word, so "50 m3" stays.
 */
const inlineReferences =
  /\s+(?:ở|tại|trong|theo|xem|in|at|from|see|per)\s+m\d+(?:\s*(?:,|;|và|and)\s*m\d+)*(?=[\s.,;:)]|$)/giu
/** "(m3)" or "(m3, m4)". */
const parenthesizedReferences = /\s*\(\s*m\d+(?:\s*[,;]\s*m\d+)*\s*\)/gi
/**
 * A trailing source list: "Nguồn: m1, m2." / "Sources: m3" (a short label and a
 * colon), or two or more bare ids. A lone bare "m3" stays: it may be a unit.
 * The label starts at a word start and its words need a space between them, so
 * a long run of letters is scanned once instead of split in every way.
 */
const trailingReferences =
  /\s*(?:(?<![\p{L}\p{M}])[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,2}\s*:\s*m\d+(?:\s*[,;]\s*m\d+)*|\bm\d+(?:\s*[,;]\s*m\d+)+)\s*(?:\.\s*)?$/giu

/**
 * Removes message-reference citations ("[m1, m2]") that a model wrote into
 * prose. Source ids belong in `refs` arrays only; this keeps any that leak into
 * a summary, title or explanation out of what people read.
 */
/** Intent fields a model sometimes fills with an enum-like code. */
const intentLabelKeys = new Set(["label", "intent"])
const codeLikeLabel = /^[a-z]+(?:_[a-z]+)+$/
/** "sales_opportunity" → "Sales opportunity": never show a raw code as a label. */
function humanizeCodeLabel(text: string) {
  const words = text.replaceAll("_", " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}
export function stripReferenceMarkers<T>(value: T, key?: string): T {
  if (key && referenceFreeKeys.has(key)) {
    return value
  }
  if (typeof value === "string") {
    const text = value
      .replace(referenceMarker, "")
      .replace(parenthesizedReferences, "")
      .replace(inlineReferences, "")
      .replace(trailingReferences, "")
      .trim()
    // "Kho: m12" is a whole title, not a citation: never strip a text to nothing.
    if (!text) {
      return value
    }
    return (
      key && intentLabelKeys.has(key) && codeLikeLabel.test(text)
        ? humanizeCodeLabel(text)
        : text
    ) as T
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripReferenceMarkers(item)) as T
  }
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        stripReferenceMarkers(item, name),
      ]),
    ) as T
  }
  return value
}
