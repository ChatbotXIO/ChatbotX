import { generateConversationAnalysis } from "@chatbotx.io/ai/conversation-intelligence"
import {
  conversationIntelligenceService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  type AIJobAnalyzeConversation,
  enqueueConversationIntelligence,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"

async function enqueueLatest(job: AIJobAnalyzeConversation["data"]) {
  try {
    await enqueueConversationIntelligence(job)
  } catch {
    logger.warn(
      { workspaceId: job.workspaceId, episodeId: job.episodeId },
      "Conversation analysis enqueue failed, awaiting dispatch",
    )
  }
}

/**
 * A finished analysis hands its workspace slot to the next due episodes
 * (manual first), so a backlog drains without waiting for the schedule, which
 * remains the safety net.
 */
async function handOffWorkspaceSlot(workspaceId: string) {
  try {
    for (const job of await conversationIntelligenceService.nextDue(
      workspaceId,
    )) {
      await enqueueLatest(job)
    }
  } catch (err) {
    logger.warn({ err, workspaceId }, "Conversation analysis hand-off failed")
  }
}

export async function handleAnalyzeConversation(
  data: AIJobAnalyzeConversation["data"],
) {
  return await withBlockedOwnerGuard(data.workspaceId, async () => {
    const claim = await conversationIntelligenceService.claim(data)
    if (claim.status === "reschedule") {
      await enqueueLatest(claim.job)
      return
    }
    if (claim.status !== "claimed") {
      return
    }
    let handOff = true
    let checkDelay = true
    try {
      const context = await conversationIntelligenceService.context(
        claim.episode,
      )
      if (!context?.length) {
        await conversationIntelligenceService.fail(
          data,
          claim.lease,
          "sourceUnavailable",
        )
        return
      }
      const result = await generateConversationAnalysis({
        ...data,
        ...claim,
        messages: context,
      })
      const saved = await conversationIntelligenceService.finish(
        data,
        claim.lease,
        result,
        claim.episode,
      )
      checkDelay = !saved
    } catch (err) {
      if (err instanceof ChatbotXException && err.data?.reason === "disabled") {
        await conversationIntelligenceService.releaseBusy(data, claim.lease)
        return
      }
      if (isAiPlatformError(err) && err.reason === "platformBusy") {
        // The worker defers the job; the refunded lease costs no attempt.
        if (
          (await conversationIntelligenceService.releaseBusy(
            data,
            claim.lease,
          )) === "superseded"
        ) {
          return
        }
        handOff = false
        throw err
      }
      let reason:
        | "invalidOutput"
        | "quotaExceeded"
        | "modelUnavailable"
        | "providerError" = "providerError"
      if (
        err instanceof ChatbotXException &&
        err.data?.reason === "tooManyOccurrences"
      ) {
        await conversationIntelligenceService.fail(
          data,
          claim.lease,
          "tooManyOccurrences",
        )
        return
      }
      if (isAiPlatformError(err) && err.reason === "creditsExhausted") {
        reason = "quotaExceeded"
      }
      if (
        err instanceof ChatbotXException &&
        err.data?.reason === "modelUnavailable"
      ) {
        reason = "modelUnavailable"
      }
      if (
        err instanceof ChatbotXException &&
        err.data?.reason === "invalidOutput"
      ) {
        reason = "invalidOutput"
      }
      if (
        (await conversationIntelligenceService.fail(
          data,
          claim.lease,
          reason,
        )) === "superseded"
      ) {
        return
      }
      checkDelay = false
      // Do not log provider responses or chat text.
      logger.warn(
        {
          workspaceId: data.workspaceId,
          episodeId: data.episodeId,
          attempt: claim.lease.attempt,
          revision: data.sourceRevision,
          conversationId: data.conversationId,
          reason,
        },
        "Conversation analysis failed",
      )
      throw new Error(`Conversation analysis failed: ${reason}`)
    } finally {
      if (handOff) {
        await handOffWorkspaceSlot(data.workspaceId)
        if (checkDelay) {
          // BullMQ starts a retained job's delay at completion, not at add().
          try {
            const pending =
              await conversationIntelligenceService.futureJob(data)
            if (pending) {
              await enqueueLatest(pending)
            }
          } catch {
            logger.warn(
              { workspaceId: data.workspaceId, episodeId: data.episodeId },
              "Conversation analysis delay refresh failed",
            )
          }
        }
      }
    }
  })
}
