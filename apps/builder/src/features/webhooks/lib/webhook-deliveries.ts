import { webhookDeliveryService, webhookService } from "@chatbotx.io/business"
import type {
  ListWebhookDeliveriesRequest,
  ListWebhookDeliveriesResponse,
  PublicWebhookDelivery,
  PublicWebhookDeliveryDetail,
  WebhookDeliveryKey,
} from "../schema/delivery"

type DeliveryRow = Awaited<ReturnType<typeof webhookDeliveryService.get>>

type WebhookScope = { webhookId: string; workspaceId: string }

/**
 * The id a person or an agent sees for a delivery. The store keys a delivery
 * by (id, createdAt), so the public id carries both: the caller passes back
 * only what the list showed, never an internal value.
 */
const toPublicDeliveryId = (key: WebhookDeliveryKey): string =>
  `${key.id}.${key.createdAt.getTime()}`

/** Safe projection: drops the claim token and lease the worker keeps on the row. */
const toPublicDelivery = (
  row: Omit<DeliveryRow, "payload">,
): PublicWebhookDelivery => ({
  id: toPublicDeliveryId(row),
  event: row.eventType,
  eventId: row.eventId,
  status: row.status,
  attemptCount: row.attemptCount,
  nextAttemptAt: row.nextAttemptAt,
  lastResponseStatus: row.lastResponseStatus,
  lastError: row.lastError,
  deliveredAt: row.deliveredAt,
  createdAt: row.createdAt,
})

export const listWebhookDeliveries = async (
  workspaceId: string,
  input: ListWebhookDeliveriesRequest,
): Promise<ListWebhookDeliveriesResponse> => {
  // The first page answers 404 for a webhook that does not exist, instead of an empty history.
  if (!input.cursor) {
    await webhookService.findWithConditionsOrFail({
      workspaceId,
      id: input.id,
    })
  }
  const page = await webhookDeliveryService.listHistory({
    workspaceId,
    webhookId: input.id,
    status: input.status,
    eventType: input.event,
    cursor: input.cursor,
    limit: input.limit,
  })
  return {
    items: page.items.map(toPublicDelivery),
    nextCursor: page.nextCursor,
  }
}

export const getWebhookDelivery = async (
  input: WebhookScope & { delivery: WebhookDeliveryKey },
): Promise<PublicWebhookDeliveryDetail> => {
  const row = await webhookDeliveryService.get({
    workspaceId: input.workspaceId,
    webhookId: input.webhookId,
    ...input.delivery,
  })
  return { ...toPublicDelivery(row), payload: row.payload }
}

/** Queues a copy of a delivery for another attempt (the service wakes the worker). */
export const resendWebhookDelivery = async (
  input: WebhookScope & { delivery: WebhookDeliveryKey },
): Promise<{ id: string }> => {
  const resent = await webhookDeliveryService.resend({
    workspaceId: input.workspaceId,
    webhookId: input.webhookId,
    ...input.delivery,
  })
  return { id: toPublicDeliveryId(resent) }
}
