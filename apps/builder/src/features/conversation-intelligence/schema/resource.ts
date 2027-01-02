import {
  aiAgentModelConfig,
  intelligenceCoverage,
  intelligenceDetails,
  intelligenceJobState,
  intelligenceOutcome,
  intelligenceOutput,
  intelligenceReason,
  intelligenceReasoning,
  intelligenceSource,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const settingsResource = z.object({
  enabled: z.boolean(),
  enabledAt: z.coerce.date().nullable(),
  activationVersion: z.number(),
  version: z.number(),
  idleSeconds: z.number(),
  intents: z.array(z.string()),
  intentDefaultsVersion: z.number(),
  orderedModels: z.array(aiAgentModelConfig),
  reasoning: intelligenceReasoning,
  canManage: z.boolean(),
})
export const modelCatalogResource = z.array(
  z.object({
    key: z.string(),
    name: z.string(),
    config: aiAgentModelConfig,
    models: z.array(z.object({ label: z.string(), value: z.string() })),
    available: z.boolean(),
    custom: z.boolean(),
  }),
)
export const analysisResource = z.object({
  id: zodBigintAsString(),
  episodeId: zodBigintAsString(),
  sourceRevision: z.number(),
  settingsVersion: z.number(),
  versionNo: z.number(),
  contentLanguage: z.string(),
  output: intelligenceOutput,
  details: intelligenceDetails.nullable().optional(),
  sources: z.array(intelligenceSource.pick({ id: true, createdAt: true })),
  coverage: intelligenceCoverage,
  model: z.string(),
  analyzedAt: z.coerce.date(),
})
export const intelligenceResource = z.object({
  preview: z.object({
    included: z.number(),
    characters: z.number(),
    firstMessageAt: z.string().nullable(),
    lastMessageAt: z.string().nullable(),
    charge: z.enum(["none", "usageBased"]),
    blockedReason: z.string().nullable(),
  }),
  enabled: z.boolean(),
  settingsVersion: z.number(),
  canAnalyze: z.boolean(),
  episode: z
    .object({
      id: zodBigintAsString(),
      sourceRevision: z.number(),
      settingsVersion: z.number(),
      eligibleMessageCount: z.number(),
      dueAt: z.coerce.date(),
      autoDueAt: z.coerce.date(),
      jobState: intelligenceJobState,
      errorCode: intelligenceReason.nullable(),
      attempts: z.number(),
    })
    .nullable(),
  analysis: analysisResource.nullable(),
  stale: z.boolean(),
  sourceUnavailable: z.boolean(),
})
export const analysisRequestResource = z.object({
  disposition: z.enum(["reused", "running", "queued"]),
  analysisId: zodBigintAsString().nullable(),
  job: z.object({
    conversationId: zodBigintAsString(),
    episodeId: zodBigintAsString(),
    sourceRevision: z.number(),
    settingsVersion: z.number(),
    dueAt: z.string(),
  }),
})
export const evidenceResource = z.object({
  messageId: zodBigintAsString(),
  createdAt: z.string(),
  text: z.string().nullable(),
})
export type IntelligenceResource = z.infer<typeof intelligenceResource>
export type IntelligenceSettingsResource = z.infer<typeof settingsResource>
export type IntelligenceModelCatalog = z.infer<typeof modelCatalogResource>

export const historyResource = z.object({
  items: z.array(
    z.object({
      id: zodBigintAsString(),
      startedAt: z.coerce.date(),
      closedAt: z.coerce.date().nullable(),
      jobState: intelligenceJobState,
      latestAnalysisId: zodBigintAsString().nullable(),
      title: z.string().nullable(),
      outcome: intelligenceOutcome.nullable(),
    }),
  ),
  nextCursor: zodBigintAsString().nullable(),
})
export const versionsResource = z.object({
  items: z.array(
    z.object({
      id: zodBigintAsString(),
      versionNo: z.number(),
      analyzedAt: z.coerce.date(),
    }),
  ),
  nextCursor: zodBigintAsString().nullable(),
})
