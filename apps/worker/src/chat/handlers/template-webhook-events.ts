import { recordOutgoingWebhookEvent } from "./send-message"

type OutgoingWebhookTarget = Parameters<typeof recordOutgoingWebhookEvent>[0]

/** The template senders' post-send announcement: only a send that dispatched something is "sent". */
export const recordTemplateSentEvent = async (
  target: OutgoingWebhookTarget,
  sentCount: number,
): Promise<void> => {
  if (sentCount > 0) {
    await recordOutgoingWebhookEvent(target, { event: "sent" })
  }
}

/**
 * The template senders' catch-path announcement. A throw after the channel
 * accepted the message is still a sent message; only a send that never left
 * and will not be retried is a failure. Call before the settle can delete the row.
 */
export const recordTemplateThrowEvent = async (
  target: OutgoingWebhookTarget,
  state: { accepted: boolean; willRetry: boolean; error: unknown },
): Promise<void> => {
  if (state.accepted) {
    await recordOutgoingWebhookEvent(target, { event: "sent" })
  } else if (!state.willRetry) {
    await recordOutgoingWebhookEvent(target, {
      event: "failed",
      error: state.error,
    })
  }
}
