import { aiTimeouts } from "@chatbotx.io/ai"
import { automatedResponseService } from "@chatbotx.io/automated-response"
import {
  aiAgentService,
  conversationService,
  workspaceService,
} from "@chatbotx.io/business"
import {
  type AIAgentProviderModels,
  aiAgentActionRulesSchema,
} from "@chatbotx.io/database/partials"
import {
  createMessageRepository,
  getSafeSinceTime,
} from "@chatbotx.io/database/repositories"
import { emit } from "@chatbotx.io/event-bus"
import { distributedLock } from "@chatbotx.io/redis"
import type { AIJobProcessHandoffReentry } from "@chatbotx.io/worker-config"
import {
  type FinishReason,
  isStepCount,
  streamText,
  ToolChoiceViolationError,
} from "ai"
import { normalizeError } from "universal-error-normalizer"
import { orderAutoReplyModels } from "../../../lib/ai/auto-reply-models"
import { createReplyModel, getProviderName } from "../../../lib/ai/reply-model"
import { detectConversationAndContactInbox } from "../../../lib/db"
import { logger } from "../../../lib/logger"
import { TRIGGER_MESSAGE_LOOKBACK_MS } from "../shared/trigger-message"
import {
  createHandoffReentrySelectionTool,
  type HandoffReentrySelection,
  hasValidHandoffReentryEvidence,
} from "./handoff-reentry-selection"
import { buildHandoffReentryClassifierPrompt } from "./prompt"
import { createAIAgentActionsTool } from "./tool-executor"

const LOCK_TIMEOUT_SECONDS = 90
const CLASSIFIER_MAX_OUTPUT_TOKENS = 128

type HandoffReentryOutcome =
  | "already_enabled"
  | "invalid_trigger_message"
  | "no_default_agent"
  | "no_eligible_rule"
  | "no_match"
  | "executed"
  | "provider_unavailable"
  | "workspace_inactive"

type HandoffReentryOutcomeContext = {
  agentId?: string
  channel?: string
  inboxId?: string
  conversationId: string
  contactId: string
  messageId: string
  modelId?: string
  outcome: HandoffReentryOutcome
  provider?: string
  reason?: string
  ruleCount?: number
  workspaceId: string
}

const FAILURE_OUTCOMES = new Set<HandoffReentryOutcome>([
  "workspace_inactive",
  "invalid_trigger_message",
  "no_default_agent",
  "no_eligible_rule",
  "no_match",
  "provider_unavailable",
])

function eligibleRules(
  rules: ReturnType<typeof aiAgentActionRulesSchema.parse>,
) {
  return rules.filter(
    (rule) =>
      rule.actions.length === 1 && rule.actions[0]?.type === "transfer_to_bot",
  )
}

function logOutcome(input: HandoffReentryOutcomeContext) {
  logger.info(
    {
      ...input,
      actionToolAvailable: (input.ruleCount ?? 0) > 0,
      actionToolCalled:
        input.outcome === "executed" || input.outcome === "no_match",
    },
    "[ai-agent-actions] handoff re-entry outcome",
  )
}

async function completeOutcome(
  input: HandoffReentryOutcomeContext,
): Promise<void> {
  logOutcome(input)
  if (!FAILURE_OUTCOMES.has(input.outcome)) {
    return
  }

  try {
    await emit("analytics:dashboard", {
      eventType: "message:bot_received",
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      channel: input.channel,
      inboxId: input.inboxId,
      messageId: input.messageId,
      occurredAt: new Date(),
      hasResponse: false,
      responseType: "none",
      routeType: "fallback",
      result: "fallback",
      aiProvider: input.provider ?? "none",
      metadata: {
        latency: 0,
        fallbackReason: "handler_error_to_fallback",
        triggerContext: {
          triggerSource: "worker",
          triggerHandler: "processHandoffReentry",
          triggerType: `ai_agent_handoff_reentry_${input.outcome}`,
        },
      },
    })
  } catch (err) {
    // Failing the job here would retry it, and pay for the classifier again.
    logger.warn(
      {
        err: normalizeError(err),
        conversationId: input.conversationId,
        messageId: input.messageId,
        workspaceId: input.workspaceId,
      },
      "[ai-agent-actions] handoff re-entry outcome event failed",
    )
  }
}

/**
 * Why a classifier call without a selection failed, or null when the model
 * finished normally but did not call the tool: that is a "no match" answer.
 */
function classifierFailure(
  streamError: unknown,
  finishReason: FinishReason,
): unknown {
  if (ToolChoiceViolationError.isInstance(streamError)) {
    return streamError.finishReason === "error" ? streamError : null
  }
  if (streamError) {
    return streamError
  }
  return finishReason === "error"
    ? new Error("The classifier stream finished with an error")
    : null
}

/**
 * Runs only while an explicit human handoff is still active. This is not a
 * reply pass: it has one forced selection tool and can only enable the bot
 * after the selected rule's evidence is validated against the trigger message.
 */
export async function processHandoffReentry(
  props: AIJobProcessHandoffReentry["data"],
): Promise<void> {
  const { conversation, contactInbox } =
    await detectConversationAndContactInbox({
      conversationId: props.conversationId,
      contactInboxId: props.contactInboxId,
    })
  // Analytics attribution of every outcome event below.
  const attribution = {
    channel: contactInbox.channel,
    inboxId: contactInbox.inboxId,
  }

  const workspace = await workspaceService.findById({
    fresh: true,
    id: conversation.workspaceId,
  })
  if (!workspaceService.isActiveNow(workspace)) {
    await completeOutcome({
      ...attribution,
      conversationId: conversation.id,
      contactId: conversation.contactId,
      messageId: props.messageId,
      outcome: "workspace_inactive",
      workspaceId: conversation.workspaceId,
    })
    return
  }

  await distributedLock.runExclusive({
    key: `ai-action-handoff-reentry-${conversation.id}`,
    timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
    fn: async () => {
      const currentConversation = await conversationService.findBy({
        where: { id: conversation.id, workspaceId: conversation.workspaceId },
      })

      const messages = await createMessageRepository()
      const triggerMessage = await messages.findTriggerMessage({
        id: props.messageId,
        conversationId: conversation.id,
        workspaceId: conversation.workspaceId,
        sinceTime:
          getSafeSinceTime(
            contactInbox.lastMessageAt ?? contactInbox.createdAt,
            TRIGGER_MESSAGE_LOOKBACK_MS,
          ) ?? new Date(0),
      })
      if (triggerMessage?.senderType !== "contact" || !triggerMessage.text) {
        await completeOutcome({
          ...attribution,
          conversationId: conversation.id,
          contactId: conversation.contactId,
          messageId: props.messageId,
          outcome: "invalid_trigger_message",
          workspaceId: conversation.workspaceId,
        })
        return
      }
      const triggerMessageText = triggerMessage.text

      const forwardTriggerMessage = async () => {
        await automatedResponseService.enqueue({
          conversationId: conversation.id,
          contactInboxId: contactInbox.id,
          messageId: props.messageId,
          messageCreatedAt: triggerMessage.createdAt,
          messageText: triggerMessageText,
          workspaceId: conversation.workspaceId,
        })
      }

      if (!currentConversation || currentConversation.botEnabled) {
        await forwardTriggerMessage()
        await completeOutcome({
          ...attribution,
          conversationId: conversation.id,
          contactId: conversation.contactId,
          messageId: props.messageId,
          outcome: "already_enabled",
          workspaceId: conversation.workspaceId,
        })
        return
      }

      const aiAgent = await aiAgentService.findDefault(conversation.workspaceId)
      if (!aiAgent) {
        await completeOutcome({
          ...attribution,
          conversationId: conversation.id,
          contactId: conversation.contactId,
          messageId: props.messageId,
          outcome: "no_default_agent",
          workspaceId: conversation.workspaceId,
        })
        return
      }

      const parsedRules = aiAgentActionRulesSchema.safeParse(
        aiAgent.actionRules,
      )
      if (!parsedRules.success) {
        logger.warn(
          {
            err: normalizeError(parsedRules.error),
            agentId: aiAgent.id,
            conversationId: conversation.id,
            workspaceId: conversation.workspaceId,
          },
          "[ai-agent-actions] invalid handoff re-entry rules",
        )
      }
      const rules = parsedRules.success ? eligibleRules(parsedRules.data) : []
      if (rules.length === 0) {
        await completeOutcome({
          ...attribution,
          agentId: aiAgent.id,
          conversationId: conversation.id,
          contactId: conversation.contactId,
          messageId: props.messageId,
          outcome: "no_eligible_rule",
          workspaceId: conversation.workspaceId,
        })
        return
      }

      const providers = orderAutoReplyModels(
        aiAgent.models as AIAgentProviderModels,
        workspace,
      )
      const attemptedModels = new Set<string>()
      // Set once a model answered; from then on no other model is asked, so a
      // later error can neither charge again nor run the action twice.
      let answer: {
        modelId: string
        provider: string
        selection: HandoffReentrySelection | null
      } | null = null
      for (const providerInfo of providers) {
        const provider = getProviderName(providerInfo)
        const modelId = providerInfo.model
        const modelConfig = await createReplyModel({
          attemptedModels,
          workspaceId: conversation.workspaceId,
          providerInfo,
        })
        if (!modelConfig) {
          continue
        }

        // `undefined` until the model selects; `null` is an explicit no match.
        const selectionState: {
          current: HandoffReentrySelection | null | undefined
        } = { current: undefined }
        const selectionTool = createHandoffReentrySelectionTool({
          onSelection: (selected) => {
            selectionState.current = selected
          },
          rules,
        })

        // `text` resolves empty when the provider fails inside the stream.
        let streamError: unknown
        let finished = false
        try {
          const result = await streamText({
            model: modelConfig.model,
            instructions: buildHandoffReentryClassifierPrompt({
              actionPrompt: aiAgent.actionPrompt,
            }),
            messages: [{ role: "user", content: triggerMessageText }],
            maxOutputTokens: CLASSIFIER_MAX_OUTPUT_TOKENS,
            temperature: aiAgent.temperature,
            tools: { select_handoff_reentry_rule: selectionTool },
            toolChoice: {
              type: "tool",
              toolName: "select_handoff_reentry_rule",
            },
            stopWhen: isStepCount(1),
            timeout: {
              totalMs: aiTimeouts.aiTotal,
              stepMs: aiTimeouts.aiStep,
              firstChunkMs: aiTimeouts.aiFirstChunk,
              chunkMs: aiTimeouts.aiChunk,
            },
            onError: ({ error }) => {
              streamError ??= error
            },
          })
          await result.text
          const finishReason = await result.finishReason

          if (selectionState.current === undefined) {
            const failure = classifierFailure(streamError, finishReason)
            if (failure) {
              throw failure
            }
          }
          finished = true
        } catch (err) {
          logger.warn(
            {
              err: normalizeError(err),
              agentId: aiAgent.id,
              conversationId: conversation.id,
              messageId: props.messageId,
              modelId,
              provider,
              workspaceId: conversation.workspaceId,
            },
            "[ai-agent-actions] handoff re-entry provider failed",
          )
        }
        // A selection made before a late error is still an answer.
        if (finished || selectionState.current !== undefined) {
          answer = {
            modelId,
            provider,
            selection: selectionState.current ?? null,
          }
          break
        }
      }

      if (!answer) {
        await completeOutcome({
          ...attribution,
          agentId: aiAgent.id,
          conversationId: conversation.id,
          contactId: conversation.contactId,
          messageId: props.messageId,
          outcome: "provider_unavailable",
          ruleCount: rules.length,
          workspaceId: conversation.workspaceId,
        })
        return
      }

      const { modelId, provider, selection } = answer
      const selectedRule = selection
        ? rules.find((rule) => rule.id === selection.ruleId)
        : null
      const evidenceIsValid =
        selection &&
        hasValidHandoffReentryEvidence(
          triggerMessageText,
          selection.whenEvidence,
        ) &&
        hasValidHandoffReentryEvidence(
          triggerMessageText,
          selection.returnToBotEvidence,
        )
      if (!(selectedRule && evidenceIsValid)) {
        await completeOutcome({
          ...attribution,
          agentId: aiAgent.id,
          conversationId: conversation.id,
          contactId: conversation.contactId,
          messageId: props.messageId,
          modelId,
          outcome: "no_match",
          provider,
          reason: selection ? "invalid_evidence" : "no_selection",
          ruleCount: rules.length,
          workspaceId: conversation.workspaceId,
        })
        return
      }

      const actionTool = createAIAgentActionsTool({
        context: {
          channel: contactInbox.channel,
          inboxId: contactInbox.inboxId,
          contactId: conversation.contactId,
          contactInboxId: contactInbox.id,
          conversationId: conversation.id,
          ruleId: "",
          triggerMessageId: props.messageId,
          workspaceId: conversation.workspaceId,
        },
        executedRuleIds: new Set<string>(),
        rules: [selectedRule],
      })
      if (!actionTool.execute) {
        throw new Error("AI Action tool must be executable")
      }
      await actionTool.execute(
        { matches: [{ ruleId: selectedRule.id }] },
        {
          context: undefined,
          messages: [],
          toolCallId: props.messageId,
        },
      )

      const enabledConversation = await conversationService.findBy({
        where: {
          id: conversation.id,
          workspaceId: conversation.workspaceId,
        },
      })
      const outcome: HandoffReentryOutcome = enabledConversation?.botEnabled
        ? "executed"
        : "no_match"
      if (outcome === "executed") {
        await forwardTriggerMessage()
      }
      await completeOutcome({
        ...attribution,
        agentId: aiAgent.id,
        conversationId: conversation.id,
        contactId: conversation.contactId,
        messageId: props.messageId,
        modelId,
        outcome,
        provider,
        ruleCount: rules.length,
        workspaceId: conversation.workspaceId,
      })
    },
  })
}
