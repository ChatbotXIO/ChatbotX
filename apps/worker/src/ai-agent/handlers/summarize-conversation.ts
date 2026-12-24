import {
  MAX_CONVERSATION_HISTORY,
  RECENT_CONVERSATION_HISTORY,
  SUMMARY_COOLDOWN_MS,
} from "@chatbotx.io/ai"
import {
  type AIMessage,
  aiContextStore,
  isSameContextMessage,
  rememberProcessedMessages,
  summarizeConversation,
} from "@chatbotx.io/ai/server"
import { aiAgentService, conversationService } from "@chatbotx.io/business"
import { aiAgentProviderModels } from "@chatbotx.io/database/partials"
import {
  AIJobAction,
  type AIJobSummarizeConversation,
  aiAgentQueue,
  aiJobSummarizeConversationDataSchema,
} from "@chatbotx.io/worker-config"
import { autoReplyModels } from "../../lib/ai/auto-reply-models"
import { logger } from "../../lib/logger"

function removeSummarizedMessages(
  history: AIMessage[],
  messagesToSummarize: AIMessage[],
): AIMessage[] {
  const consumedSeqs = new Set<number>()
  const legacyConsumed: AIMessage[] = []
  for (const msg of messagesToSummarize) {
    if (msg.seq === undefined) {
      legacyConsumed.push(msg)
    } else {
      consumedSeqs.add(msg.seq)
    }
  }

  return history.filter((h) => {
    // Entries cached before `seq` existed (24h Redis TTL) — fall back to the
    // old identity check for just these stragglers.
    if (h.seq === undefined) {
      return !legacyConsumed.some((s) => isSameContextMessage(s, h))
    }
    return !consumedSeqs.has(h.seq)
  })
}

const released = {
  summarizing: false,
  summarizingStartedAt: null,
  needsResummarize: false,
}

async function claimSummary(conversationId: string, agentId?: string) {
  return await aiContextStore.runExclusive(conversationId, async () => {
    const context = await aiContextStore.get(conversationId)
    const now = Date.now()
    if (!context || context.summaryRetryAfter > now) {
      return null
    }
    if (context.summarizing) {
      const age = now - (context.summarizingStartedAt ?? context.updatedAt)
      if (age < SUMMARY_COOLDOWN_MS) {
        return null
      }
      logger.warn(
        { conversationId, age },
        "[summarizer-worker] Recovering stale summary job",
      )
    }
    // Jobs from before agentId was added can already be partway through
    // compaction. A duplicate new job must not summarize arrivals after a run.
    const threshold = agentId
      ? MAX_CONVERSATION_HISTORY
      : RECENT_CONVERSATION_HISTORY
    if (context.history.length <= threshold) {
      if (context.summarizing || context.needsResummarize) {
        await aiContextStore.update(conversationId, released)
      }
      return null
    }
    await aiContextStore.update(conversationId, {
      summarizing: true,
      summarizingStartedAt: now,
      needsResummarize: false,
    })
    return {
      startedAt: now,
      existingSummary: context.summary,
      messages: context.history.slice(0, -RECENT_CONVERSATION_HISTORY),
    }
  })
}

async function summarizeSnapshot(
  conversationId: string,
  agentId: string | undefined,
  snapshot: NonNullable<Awaited<ReturnType<typeof claimSummary>>>,
) {
  const conversation = await conversationService.findBy({
    where: { id: conversationId },
  })
  if (!conversation) {
    return null
  }
  const { workspaceId } = conversation
  const agent = agentId
    ? await aiAgentService.findBy({ where: { id: agentId, workspaceId } })
    : await aiAgentService.findDefault(workspaceId)
  if (agentId && !agent) {
    return null
  }
  const preferredModels = await autoReplyModels(
    workspaceId,
    aiAgentProviderModels.parse(agent?.models),
  )
  return await summarizeConversation({
    workspaceId,
    messages: snapshot.messages,
    existingSummary: snapshot.existingSummary,
    preferredModels,
  })
}

export async function handleSummarizeConversation(
  data: AIJobSummarizeConversation["data"],
) {
  const parsed = aiJobSummarizeConversationDataSchema.safeParse(data)
  if (!parsed.success) {
    logger.warn(
      { errors: parsed.error.flatten() },
      "[summarizer-worker] Invalid summarize payload",
    )
    return
  }
  const { conversationId, agentId } = parsed.data
  const snapshot = await claimSummary(conversationId, agentId)
  if (!snapshot) {
    return
  }

  try {
    const result = await summarizeSnapshot(conversationId, agentId, snapshot)
    const followUpId = await aiContextStore.runExclusive(
      conversationId,
      async () => {
        const latest = await aiContextStore.get(conversationId)
        // A reset, cache expiry or replacement job invalidates this result.
        if (
          !latest?.summarizing ||
          latest.summarizingStartedAt !== snapshot.startedAt
        ) {
          return null
        }
        if (!result?.success) {
          logger.warn(
            { conversationId, reason: result?.reason ?? "missingContext" },
            "[summarizer-worker] Keeping history after failed summary",
          )
          await aiContextStore.update(conversationId, {
            ...released,
            summaryRetryAfter: Date.now() + SUMMARY_COOLDOWN_MS,
          })
          return null
        }
        const history = removeSummarizedMessages(
          latest.history,
          snapshot.messages,
        )
        await aiContextStore.update(conversationId, {
          ...released,
          summary: result.summary,
          summaryRetryAfter: 0,
          summarizedMessageIds: rememberProcessedMessages(
            latest.summarizedMessageIds,
            snapshot.messages,
          ),
          history,
        })
        // BullMQ ignores an add with the active job's ID. The new head
        // distinguishes this window from the window we just committed.
        return history.length > MAX_CONVERSATION_HISTORY
          ? `summarize-${conversationId}-${history[0].seq ?? latest.nextSeq}`
          : null
      },
    )
    if (followUpId) {
      await aiAgentQueue
        .add(
          AIJobAction.summarizeConversation,
          { type: AIJobAction.summarizeConversation, data: parsed.data },
          { jobId: followUpId, removeOnComplete: true, removeOnFail: true },
        )
        .catch((err) => {
          logger.error(
            { err, conversationId },
            "[summarizer-worker] Failed to requeue after a successful summary",
          )
        })
    }
  } catch (err) {
    await aiContextStore
      .runExclusive(conversationId, async () => {
        const latest = await aiContextStore.get(conversationId)
        if (
          latest?.summarizing &&
          latest.summarizingStartedAt === snapshot.startedAt
        ) {
          await aiContextStore.update(conversationId, released)
        }
      })
      .catch((resetError) => {
        logger.error(
          { err: resetError, conversationId },
          "[summarizer-worker] Failed to reset stuck 'summarizing' flag",
        )
      })
    logger.error(
      { err, conversationId },
      "[summarizer-worker] Failed to summarize conversation",
    )
    throw err
  }
}
