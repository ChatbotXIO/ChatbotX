import {
  type AiPlatformAgentProvider,
  aiPlatformAgentProviders,
  type PlatformAiCapability,
} from "@chatbotx.io/database/partials"
import { normalizeLegacyAIModelId } from "@chatbotx.io/database/partials/ai-models/legacy"
import { SAM_MODEL } from "@chatbotx.io/database/partials/ai-models/sam"
import type { FlowVersionModel } from "@chatbotx.io/database/types"
import { stepTypes } from "@chatbotx.io/flow-config"
import { z } from "zod"
import { ChatbotXException } from "../errors"
import {
  assertPlatformModelAllowedRegistered,
  checkPlatformModelAllowedRegistered,
} from "./model-gate-registry"
import { isPlatformManagedAgent } from "./stored-model"

/** One AI step's (provider, model, capability), with its node for the message. */
export type FlowAiModelUse = {
  nodeName: string
  provider: AiPlatformAgentProvider
  model: string
  capability: PlatformAiCapability
}

/** An AI step whose model the platform key serving the workspace refuses. */
export type FlowPlatformModelProblem = FlowAiModelUse & { reason: string }

const capabilityByStepType: Partial<Record<string, PlatformAiCapability>> = {
  [stepTypes.enum.aiGenerateText]: "chat",
  [stepTypes.enum.aiExtractData]: "chat",
  [stepTypes.enum.aiAnalyzeImage]: "chat",
  [stepTypes.enum.aiGenerateImage]: "imageGenerate",
  [stepTypes.enum.aiEditImage]: "imageEdit",
  [stepTypes.enum.aiSpeechToText]: "speechToText",
  [stepTypes.enum.aiTextToSpeech]: "textToSpeech",
  [stepTypes.enum.aiSegmentImage]: "imageSegment",
}

const flowNodesSchema = z.array(
  z
    .object({
      data: z
        .object({
          name: z.string().optional(),
          details: z
            .object({
              steps: z.array(z.record(z.string(), z.unknown())).optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .passthrough(),
)

/**
 * Every AI step that may run on a platform key, with the model it calls.
 * Segment image always runs Muse SAM. Steps on an `openaiCompatible` or other
 * non-platform provider are skipped; a malformed step is left to the other
 * publish checks.
 */
export const collectFlowAiModelUses = (
  nodes: FlowVersionModel["nodes"],
): FlowAiModelUse[] => {
  const parsed = flowNodesSchema.safeParse(nodes)
  if (!parsed.success) {
    return []
  }
  return parsed.data.flatMap((node) =>
    (node.data?.details?.steps ?? []).flatMap((step): FlowAiModelUse[] => {
      const capability = capabilityByStepType[String(step.stepType)]
      if (!capability) {
        return []
      }
      const nodeName = node.data?.name ?? ""
      if (capability === "imageSegment") {
        return [{ nodeName, provider: "muse", model: SAM_MODEL, capability }]
      }
      const provider = aiPlatformAgentProviders.safeParse(step.provider)
      const model = typeof step.model === "string" ? step.model.trim() : ""
      if (!(provider.success && model)) {
        return []
      }
      return [
        {
          nodeName,
          provider: provider.data,
          model: normalizeLegacyAIModelId(provider.data, model),
          capability,
        },
      ]
    }),
  )
}

/**
 * The AI steps of a flow whose model is not enabled on the platform key that
 * serves the workspace. Only providers the workspace connected with the
 * platform key are checked; an own-key provider is never gated by policy.
 */
export const findFlowPlatformModelProblems = async (input: {
  workspaceId: string
  nodes: FlowVersionModel["nodes"]
}): Promise<FlowPlatformModelProblem[]> => {
  const uses = collectFlowAiModelUses(input.nodes)
  if (uses.length === 0) {
    return []
  }
  const platformProviders = new Map<AiPlatformAgentProvider, boolean>()
  const problems: FlowPlatformModelProblem[] = []
  const checked = new Set<string>()
  for (const use of uses) {
    if (!platformProviders.has(use.provider)) {
      platformProviders.set(
        use.provider,
        await isPlatformManagedAgent(input.workspaceId, use.provider),
      )
    }
    const key = `${use.provider}:${use.model}:${use.capability}`
    if (!platformProviders.get(use.provider) || checked.has(key)) {
      continue
    }
    checked.add(key)
    const result = await checkPlatformModelAllowedRegistered({
      workspaceId: input.workspaceId,
      provider: use.provider,
      model: use.model,
      capability: use.capability,
    })
    if (!result.ok) {
      problems.push({ ...use, reason: result.reason })
    }
  }
  return problems
}

/**
 * Publish gate (UI, `/v1/flows/{id}/publish`, `/v1/flows` with `publish`,
 * `/v1/flows/validate`): refuses a flow whose AI step on the platform key uses
 * a model the key's policy has not enabled. Drafts and template installs are
 * never refused — the runtime gate stops the call and the editor warns.
 */
export const assertFlowPlatformModelsPublishable = async (input: {
  workspaceId: string
  nodes: FlowVersionModel["nodes"]
}): Promise<void> => {
  const problems = await findFlowPlatformModelProblems(input)
  const [first] = problems
  if (!first) {
    return
  }
  const error = new ChatbotXException(
    `"${first.nodeName}": the model ${first.model} is not enabled for the platform AI key`,
    "aiPlatformModelNotEnabled",
    422,
  )
  error.data = {
    model: first.model,
    capability: first.capability,
    reason: first.reason,
    nodeName: first.nodeName,
    provider: first.provider,
    problemCount: problems.length,
  }
  throw error
}

/**
 * Save gate for a chat model chosen in a setting (Inbox translation, social
 * post feed): when the workspace connected `provider` with the platform key,
 * the model must be enabled for `chat` on the credential serving it. An own
 * key or an `openaiCompatible` integration is never gated.
 */
export const assertPlatformChatModelAllowed = async (input: {
  workspaceId: string
  provider: string
  model: string
}): Promise<void> => {
  const provider = aiPlatformAgentProviders.safeParse(input.provider)
  if (!provider.success) {
    return
  }
  if (!(await isPlatformManagedAgent(input.workspaceId, provider.data))) {
    return
  }
  await assertPlatformModelAllowedRegistered({
    workspaceId: input.workspaceId,
    provider: provider.data,
    model: normalizeLegacyAIModelId(provider.data, input.model.trim()),
    capability: "chat",
  })
}
