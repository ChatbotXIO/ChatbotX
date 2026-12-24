import {
  messagesConditionValueSchema,
  type WebhookMessageEvent,
} from "@chatbotx.io/database/partials"
import { listWebhookMessageSubscriptions } from "@chatbotx.io/database/repositories"
import {
  type MessageSubscription,
  MessageSubscriptionCache,
  type MessageSubscriptionsByEvent,
} from "@chatbotx.io/events"
import { getChildLogger } from "@chatbotx.io/logger"

const log = getChildLogger("webhook-message-subscriptions")

/** Builds `event -> subscriptions` of a workspace from the `messages` conditions of its active webhooks. */
const loadMessageSubscriptions = async (
  workspaceId: string,
): Promise<MessageSubscriptionsByEvent> => {
  const byEvent: MessageSubscriptionsByEvent = {}
  for (const row of await listWebhookMessageSubscriptions(workspaceId)) {
    const value = messagesConditionValueSchema.safeParse(row.value)
    if (!value.success) {
      // Validated on write; a row that fails here is damaged, and one bad webhook must not silence the others.
      log.error(
        { err: value.error, webhookId: row.webhookId, workspaceId },
        "Skipping a messages condition with an invalid value",
      )
      continue
    }
    const subscription: MessageSubscription = {
      webhookId: row.webhookId,
      inboxScope: value.data.inboxScope,
      inboxIds: new Set(value.data.inboxIds),
    }
    for (const event of value.data.events) {
      const forEvent = byEvent[event] ?? []
      forEvent.push(subscription)
      byEvent[event] = forEvent
    }
  }
  return byEvent
}

let cache: MessageSubscriptionCache | undefined

/** Created on first use, so importing this module has no side effects. */
const getCache = (): MessageSubscriptionCache => {
  cache ??= new MessageSubscriptionCache(loadMessageSubscriptions)
  return cache
}

export const messageSubscriptionCache = {
  get: async (workspaceId: string) => await getCache().get(workspaceId),
  invalidate: async (workspaceId: string) =>
    await getCache().invalidate(workspaceId),
}

/** The webhooks that want `event` from `inboxId`: `all` matches every inbox, including ones connected later; `selected` only the listed ones. */
export const subscribedWebhookIds = (
  byEvent: MessageSubscriptionsByEvent,
  event: WebhookMessageEvent,
  inboxId: string,
): string[] =>
  (byEvent[event] ?? [])
    .filter(
      (subscription) =>
        subscription.inboxScope === "all" || subscription.inboxIds.has(inboxId),
    )
    .map((subscription) => subscription.webhookId)
