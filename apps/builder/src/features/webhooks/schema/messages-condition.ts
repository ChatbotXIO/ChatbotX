import {
  messagesConditionValueSchema,
  WEBHOOK_MESSAGES_CONDITION_TYPE,
  webhookMessageEvents,
} from "@chatbotx.io/database/partials"
import z from "zod"
import { allConditions } from "../../conditions/schema"
import { adsAttentionCondition } from "./ads-attention-condition"

/**
 * The webhook-only condition for message events. It is not part of
 * `allConditions` (shared with triggers, which cannot listen to messages): only
 * the webhook schemas below accept it.
 */
export const messagesCondition = z.object({
  id: z
    .string()
    .optional()
    .describe(
      "Existing condition id (numeric string) when keeping the condition returned by `webhooks.get`; omit for a new one.",
    ),
  type: z
    .literal(WEBHOOK_MESSAGES_CONDITION_TYPE)
    .describe('Condition type "messages".'),
  value: messagesConditionValueSchema.describe(
    'Which message events to send and from which inboxes. `events`: one or more of "received" (a contact wrote), "sent" (a message left the workspace), "read" (the contact opened it) and "failed" (it did not arrive). `inboxScope`: "all" sends from every inbox, including inboxes connected later (`inboxIds` must be empty); "selected" sends only from the inboxes in `inboxIds` (ids from `inboxes.list`), never from ones connected later. A webhook has at most one messages condition.',
  ),
})
type MessagesCondition = z.infer<typeof messagesCondition>

export const defaultMessagesCondition = (): MessagesCondition => ({
  type: WEBHOOK_MESSAGES_CONDITION_TYPE,
  value: {
    events: [webhookMessageEvents.enum.received],
    inboxScope: "all",
    inboxIds: [],
  },
})

export const webhookConditionSchema = z.union([
  ...Object.values(allConditions),
  messagesCondition,
  adsAttentionCondition,
])
