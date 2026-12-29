import {
  messagesConditionValueSchema,
  WEBHOOK_ADS_ATTENTION_CONDITION_TYPE,
  WEBHOOK_MESSAGES_CONDITION_TYPE,
  webhookMessageEvents,
} from "@chatbotx.io/database/partials"
import z from "zod"
import { allConditions } from "../../conditions/schema"
import {
  adsAttentionConditionDoc,
  CONDITION_ID_DESCRIPTION,
  describeConditionTypes,
  messagesConditionDoc,
  triggerConditionDocs,
  withConditionDocs,
} from "../../conditions/schema/docs"
import { adsAttentionCondition } from "./ads-attention-condition"

/**
 * The webhook-only condition for message events. It is not part of
 * `allConditions` (shared with triggers, which cannot listen to messages): only
 * the webhook schemas below accept it.
 */
export const messagesCondition = withConditionDocs(
  z.object({
    id: z.string().optional().describe(CONDITION_ID_DESCRIPTION),
    type: z
      .literal(WEBHOOK_MESSAGES_CONDITION_TYPE)
      .describe('Condition type "messages".'),
    value: messagesConditionValueSchema.describe(
      "Which message events to send (`events`) and from which inboxes (`inboxScope` + `inboxIds`). Pick the shape by `inboxScope`: `all` or `selected`.",
    ),
  }),
  WEBHOOK_MESSAGES_CONDITION_TYPE,
  messagesConditionDoc,
)
type MessagesCondition = z.infer<typeof messagesCondition>

export const defaultMessagesCondition = (): MessagesCondition => ({
  type: WEBHOOK_MESSAGES_CONDITION_TYPE,
  value: {
    events: [webhookMessageEvents.enum.received],
    inboxScope: "all",
    inboxIds: [],
  },
})

/** Picks the condition by its `type`, as `conditionSchema` does for triggers. */
export const webhookConditionSchema = z.discriminatedUnion("type", [
  messagesCondition,
  adsAttentionCondition,
  ...Object.values(allConditions),
])

const webhookConditionDocs = {
  [WEBHOOK_MESSAGES_CONDITION_TYPE]: messagesConditionDoc,
  [WEBHOOK_ADS_ATTENTION_CONDITION_TYPE]: adsAttentionConditionDoc,
  ...triggerConditionDocs,
}

/** Ready-to-send `conditions` values the docs page shows as examples. */
const webhookConditionsExamples = [
  [
    {
      type: WEBHOOK_MESSAGES_CONDITION_TYPE,
      value: { events: ["received"], inboxScope: "all", inboxIds: [] },
    },
  ],
  [
    {
      type: WEBHOOK_MESSAGES_CONDITION_TYPE,
      value: {
        events: ["received", "sent"],
        inboxScope: "selected",
        inboxIds: ["123456789"],
      },
    },
    { type: "newContact" },
    { type: "tagApplied", sourceId: "987654321" },
  ],
]

/** The public API's `conditions` field of `webhooks.create` and `webhooks.update`. */
export const webhookConditionsInput = z
  .array(webhookConditionSchema)
  .min(1)
  .meta({
    description: describeConditionTypes(
      "Events this webhook listens to: a delivery (HTTP POST with JSON) is sent whenever any of them happens. Each delivery's `event` field names what happened; system events also carry `contact_id` and `timestamp`.",
      webhookConditionDocs,
      { webhookEvents: true },
    ),
    examples: webhookConditionsExamples,
  })
