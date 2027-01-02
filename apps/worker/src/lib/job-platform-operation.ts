import { withPlatformOperation } from "@chatbotx.io/business/ai-platform/runtime"
import type { QueueName } from "@chatbotx.io/worker-config"
import type { Processor } from "bullmq"

const providerQueues = new Set<QueueName>([
  "aiAgent",
  "integration",
  "heavy",
  "postStudio",
  "callTranscription",
])
const backgroundActions = new Set([
  "analyzeConversation",
  "processAIFile",
  "processConversationSource",
  "processPendingEmbedding",
  "processConversationSourceEmbedding",
  "summarizeConversation",
  "transcribeCall",
  "buildPageProfile",
  "prepareAiSeriesRun",
  "writePlanDrafts",
])

// Older integration jobs carry a ConversationModel in conversationId.
// Persist only the numeric id, never the object or a channel identifier.
const numericId = /^\d{1,19}$/
function conversationIdOf(value: unknown) {
  const id =
    value && typeof value === "object" && "id" in value ? value.id : value
  if (typeof id !== "string" || !numericId.test(id)) {
    return
  }
  return BigInt(id) <= 9_223_372_036_854_775_807n ? id : undefined
}

/**
 * BullMQ preserves timestamp and attemptsMade on stalled redelivery and
 * moveToDelayed. A real retry increments attemptsMade, and a newly enqueued
 * job may reuse the same custom id with a new timestamp.
 */
export function withJobPlatformOperation<T>(
  queue: QueueName,
  process: Processor<T>,
): Processor<T> {
  if (!providerQueues.has(queue)) {
    return process
  }
  return (job, token, signal) => {
    const payload = job.data as
      | {
          type?: unknown
          data?: { conversationId?: unknown }
        }
      | undefined
    const feature = typeof payload?.type === "string" ? payload.type : queue
    return withPlatformOperation(
      {
        operationId: `bullmq:${queue}:${job.id}:${job.timestamp}`,
        jobId: job.id,
        feature,
        conversationId: conversationIdOf(payload?.data?.conversationId),
        background: backgroundActions.has(feature),
        attempt: job.attemptsMade + 1,
      },
      () => process(job, token, signal),
    )
  }
}
