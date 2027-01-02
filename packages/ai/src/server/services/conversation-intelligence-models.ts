import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import { integrationOpenaiCompatibleService } from "@chatbotx.io/business/integration-openai-compatible/service"
import {
  type AIAgentModelConfig,
  intelligenceModelKey,
} from "@chatbotx.io/database/partials"
import { aiChatProviders } from "../../models/registry"
import { getAIIntegrationInDB } from "../factory"
import { resolveTranslationModel } from "./translation-model"

export type IntelligenceModelOption = {
  key: string
  name: string
  config: AIAgentModelConfig
  models: { label: string; value: string }[]
  available: boolean
  custom: boolean
}

/** Only the projected catalog leaves this module; credentials never do. */
export async function listIntelligenceModels(
  workspaceId: string,
): Promise<IntelligenceModelOption[]> {
  const [platform, compatible, byok] = await Promise.all([
    aiPlatformWorkspaceService.getStatus({ workspaceId }),
    integrationOpenaiCompatibleService.listByWorkspaceId(workspaceId),
    Promise.all(
      aiChatProviders.map(async (entry) => ({
        entry,
        connected: !!(await getAIIntegrationInDB({
          workspaceId,
          provider: entry.provider,
        })),
      })),
    ),
  ])
  return [
    {
      key: "aiPlatform",
      name: "aiPlatform",
      config: { kind: "aiPlatform", model: platform.defaultModels.chat ?? "" },
      models: platform.models
        .filter((model) => model.capabilities.includes("chat"))
        .map((model) => ({
          label: model.name ?? model.model,
          value: model.model,
        })),
      available:
        platform.enabled && platform.available && !!platform.defaultModels.chat,
      custom: false,
    },
    ...byok.map(({ entry, connected }) => ({
      key: entry.provider,
      name: entry.provider,
      config: { provider: entry.provider, model: entry.defaultModel },
      models: entry.modelOptions,
      available: connected,
      custom: false,
    })),
    ...compatible.map((integration) => ({
      key: `openaiCompatible-${integration.id}`,
      name: integration.name,
      config: {
        kind: "openaiCompatible" as const,
        integrationId: integration.id,
        model: integration.defaultModel,
      },
      models: [],
      available: integration.enabled,
      custom: true,
    })),
  ]
}

export async function effectiveIntelligenceModels(
  workspaceId: string,
  saved: AIAgentModelConfig[],
) {
  const catalog = await listIntelligenceModels(workspaceId)
  const chosen = catalog
    .filter((entry) => entry.available)
    .map(
      (entry) =>
        saved.find((model) => intelligenceModelKey(model) === entry.key) ??
        entry.config,
    )
  const seen = new Set<string>()
  return chosen.filter((model) => {
    const key = intelligenceModelKey(model)
    const entry = catalog.find((option) => option.key === key)
    if (
      seen.has(key) ||
      !entry?.available ||
      !(
        entry.custom ||
        (key === "aiPlatform" && !model.model) ||
        entry.models.some((option) => option.value === model.model)
      )
    ) {
      return false
    }
    seen.add(key)
    return true
  })
}

export const resolveIntelligenceModel = (
  workspaceId: string,
  modelConfig: AIAgentModelConfig,
) =>
  resolveTranslationModel({
    workspaceId,
    modelConfig,
    feature: "conversationIntelligence",
  })
