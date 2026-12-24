import { providerErrorFacts } from "@chatbotx.io/ai"
import { aiContextService } from "@chatbotx.io/ai/server"
import { aiAgentService } from "@chatbotx.io/business"
import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { isMessageStorageError } from "@chatbotx.io/database/errors"
import {
  type AIAgentModelConfig,
  aiAgentProviderModels,
  aiAgentProviders,
} from "@chatbotx.io/database/partials"
import type { AIGenerateTextAgentSchema } from "@chatbotx.io/flow-config"
import { resolveContactVariablesDeep } from "@chatbotx.io/variables"
import { autoReplyModels } from "../../../lib/ai/auto-reply-models"
import { logger } from "../../../lib/logger"
import { saveResultToCustomField } from "../../utils/contact"
import type { ExecuteStepProps } from "../flow"
import { logStepProviderError } from "../flow-utils"
import { runAIAgentRunner } from "../shared/ai-agent-runner"
import { aiErrorLogProvider } from "../shared/ai-error-log-provider"
import type { ExecuteStepResult } from "../step"
import { buildAIAgentMessages } from "./messages"

export async function handleAIGenerateTextAgent({
  conversation,
  contactInbox,
  step,
  sentByUserId,
}: ExecuteStepProps<AIGenerateTextAgentSchema>): Promise<ExecuteStepResult> {
  try {
    const aiAgent = await aiAgentService.findBy({
      where: {
        id: step.aiAgentId,
        workspaceId: conversation.workspaceId,
      },
    })

    if (!aiAgent) {
      logger.error(
        { workspaceId: conversation.workspaceId, aiAgentId: step.aiAgentId },
        "[ai-generate-text-agent] AI Agent not found",
      )
      return {
        status: "error",
        errorMessage: "AI Agent not found",
        result: null,
      }
    }

    const preferredModel = resolvePreferredModel(step)
    const aiAgentModels = aiAgentProviderModels.parse(aiAgent.models)
    // Automatic context compression follows workspace opt-ins. The actual
    // flow step still runs its explicitly selected provider below.
    const aiContext = step.rememberConversation
      ? await aiContextService.getOrInitContext({
          workspaceId: conversation.workspaceId,
          conversationId: conversation.id,
          preferredModels: await autoReplyModels(
            conversation.workspaceId,
            aiAgentModels,
          ),
        })
      : null

    // The message is authored with the variable picker; resolve `{{var}}`
    // before it reaches the model (a no-op without placeholders).
    const message = await resolveContactVariablesDeep(
      conversation.contactId,
      step.message,
      { contactInbox, conversation, sentByUserId },
    )
    const messages = await buildAIAgentMessages(conversation, contactInbox, {
      ...step,
      message,
      summarizedMessageIds: aiContext?.summarizedMessageIds,
    })
    const summary = aiContext?.summary || ""
    const preferredProvider =
      step.provider === "openaiCompatible"
        ? null
        : aiAgentProviders.safeParse(step.provider)

    if (!(preferredModel || preferredProvider?.success)) {
      logger.error(
        {
          workspaceId: conversation.workspaceId,
          conversationId: conversation.id,
          stepId: step.id,
          provider: step.provider,
        },
        "[ai-generate-text-agent] Unsupported AI Agent provider",
      )
      return {
        status: "error",
        errorMessage: "Unsupported AI Agent provider",
        result: null,
      }
    }

    const result = await runAIAgentRunner({
      conversation,
      contactInbox,
      messages,
      aiAgent,
      summary,
      sentByUserId,
      ...(preferredModel
        ? { preferredModel }
        : { preferredProvider: preferredProvider?.data }),
    })

    if (!result?.responded) {
      throw new Error("AI returned no usable response")
    }

    if (result.fullText && !result.usedFallbackText && step.outputFieldId) {
      await saveResultToCustomField({
        contactId: conversation.contactId,
        customFieldId: step.outputFieldId,
        fullText: result.fullText,
        workspaceId: conversation.workspaceId,
        contactInboxId: contactInbox.id,
      })
    }

    return { status: "success", result: null }
  } catch (err) {
    if (isMessageStorageError(err)) {
      throw err
    }
    const { statusCode } = providerErrorFacts(err)
    const error = safeStepError(err, statusCode)
    logger.error(
      {
        err: error,
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        stepId: step.id,
      },
      "[ai-generate-text-agent] Step failed",
    )

    await logStepProviderError(
      aiErrorLogProvider(step.provider),
      { conversation, contactInbox },
      error,
      statusCode?.toString(),
    )
    return { status: "error", errorMessage: error.message, result: null }
  }
}

const stepFailures = new Set([
  "No model configured for the selected provider",
  "OpenAI-compatible integration is missing or disabled",
  "AI integration is missing or disabled",
  "AI tool execution failed",
  "AI returned no usable response",
])

function safeStepError(error: unknown, statusCode?: number) {
  if (isAiPlatformError(error)) {
    return error
  }
  if (error instanceof Error) {
    if (stepFailures.has(error.message)) {
      return new Error(error.message)
    }
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return new Error("AI request timed out or was cancelled")
    }
  }
  return new Error(
    Number.isInteger(statusCode)
      ? `AI provider request failed (HTTP ${statusCode})`
      : "AI request failed",
  )
}

function resolvePreferredModel(
  step: AIGenerateTextAgentSchema,
): AIAgentModelConfig | null {
  if (step.provider === "aiPlatform") {
    // "" = the default chat model of the tenant's active provider.
    return { kind: "aiPlatform", model: step.model?.trim() ?? "" }
  }
  if (step.provider !== "openaiCompatible") {
    return null
  }

  if (!(step.integrationId?.trim() && step.model?.trim())) {
    return null
  }

  return {
    kind: "openaiCompatible",
    integrationId: step.integrationId,
    model: step.model,
  }
}
