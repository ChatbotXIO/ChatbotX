import { conversationIntelligenceService } from "@chatbotx.io/business"
import { distributedLock } from "@chatbotx.io/redis"
import { enqueueConversationIntelligence } from "@chatbotx.io/worker-config"

import { normalizeError } from "universal-error-normalizer"
import { logger } from "../../lib/logger"

/** Every five minutes: the bounded retention scan. */
export const reconcileConversationIntelligence = () =>
  distributedLock.runExclusive({
    key: "schedule:conversation-intelligence",
    timeoutInSeconds: 55,
    fn: async () => {
      try {
        await conversationIntelligenceService.reconcileStorage()
      } catch (error) {
        logger.warn(
          { err: normalizeError(error) },
          "Intelligence storage reconciliation incomplete",
        )
        throw error
      }
    },
  })

/**
 * Every minute: recover expired leases and enqueue due analyses. A finished
 * analysis also hands its slot on at once; this is the safety net for crashes
 * and for workspaces with nothing running.
 */
export const dispatchConversationIntelligence = () =>
  distributedLock.runExclusive({
    key: "schedule:conversation-intelligence-dispatch",
    timeoutInSeconds: 55,
    fn: async () => {
      const errors: unknown[] = []
      for (const job of await conversationIntelligenceService.dueJobs()) {
        try {
          await enqueueConversationIntelligence(job)
        } catch (error) {
          logger.warn(
            {
              err: normalizeError(error),
              workspaceId: job.workspaceId,
              episodeId: job.episodeId,
            },
            "Intelligence enqueue failed",
          )
          errors.push(error)
        }
      }
      if (errors.length) {
        throw new AggregateError(
          errors,
          "Conversation intelligence dispatch incomplete",
        )
      }
    },
  })
