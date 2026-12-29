import z from "zod"
import { contactInfoUpdated } from "./contact-info-updated"
import { customFieldValueChanged } from "./custom-field-value-changed"
import { dateTimeBasedTrigger } from "./date-time-based-trigger"
import {
  leadReceivedConditionDoc,
  type SharedTriggerEventType,
  triggerConditionDocs,
  withConditionDocs,
} from "./docs"
import { leadReceived } from "./lead-received"
import {
  pipelineItemCreated,
  pipelineItemMovedToStage,
  pipelineItemPriorityChanged,
  pipelineItemStatusChanged,
  pipelineItemValueChanged,
} from "./pipeline-item"
import {
  contactCommentedOnPost,
  contactFirstCommentedOnPost,
} from "./post-comment"
import {
  archived,
  callEnded,
  callRecorded,
  callTranscribed,
  cartAbandoned,
  categoryAddedToCart,
  channelOrderCreated,
  contactBlockedBot,
  contactReferredANewContact,
  contactReferredExistingContact,
  contactUnblockedBot,
  contactUnsubscribedFormBroadcast,
  conversationAssigned,
  conversationTransferredToBot,
  conversationTransferredToHuman,
  conversationUnassigned,
  followUp,
  incomingCall,
  missedAudioCall,
  newContact,
  newOrder,
  orderAccepted,
  orderCancelled,
  orderConcluded,
  orderPaid,
  orderRefunded,
  orderShipped,
  productAddedToCart,
  productOrdered,
  productRemovedFromCart,
  shoppingCartSent,
  subscribedToSequence,
  unsubscribedFromSequence,
  userAskedAboutProduct,
} from "./simple-conditions"
import { tagApplied } from "./tag-applied"
import { tagRemoved } from "./tag-removed"

const undocumentedConditions = {
  tagApplied,
  tagRemoved,
  customFieldValueChanged,
  contactInfoUpdated,
  dateTimeBasedTrigger,
  conversationTransferredToHuman,
  conversationTransferredToBot,
  newContact,
  contactUnsubscribedFormBroadcast,
  archived,
  followUp,
  conversationAssigned,
  conversationUnassigned,
  subscribedToSequence,
  unsubscribedFromSequence,
  contactReferredANewContact,
  contactReferredExistingContact,
  contactBlockedBot,
  contactUnblockedBot,
  contactCommentedOnPost,
  contactFirstCommentedOnPost,
  incomingCall,
  missedAudioCall,
  callEnded,
  callRecorded,
  callTranscribed,
  shoppingCartSent,
  userAskedAboutProduct,
  newOrder,
  channelOrderCreated,
  orderAccepted,
  orderShipped,
  orderConcluded,
  orderCancelled,
  orderPaid,
  orderRefunded,
  productOrdered,
  productAddedToCart,
  productRemovedFromCart,
  categoryAddedToCart,
  cartAbandoned,
  pipelineItemCreated,
  pipelineItemMovedToStage,
  pipelineItemValueChanged,
  pipelineItemStatusChanged,
  pipelineItemPriorityChanged,
} satisfies Record<SharedTriggerEventType, z.ZodType>

const documentConditions = <
  T extends Record<SharedTriggerEventType, z.ZodType>,
>(
  conditions: T,
): T =>
  Object.fromEntries(
    // In the docs table's (grouped) order: the docs page lists them that way.
    (Object.keys(triggerConditionDocs) as SharedTriggerEventType[]).map(
      (type) => [
        type,
        withConditionDocs(conditions[type], type, triggerConditionDocs[type]),
      ],
    ),
  ) as T

/** Every condition triggers and webhooks share, each named in the API docs by its `title`. */
export const allConditions = documentConditions(undocumentedConditions)

/**
 * What a trigger can listen to: every shared condition and the ones outbound webhooks cannot
 * (a lead trigger; a webhook for leads is a later step).
 */
export const triggerConditions = {
  ...allConditions,
  leadReceived: withConditionDocs(
    leadReceived,
    "leadReceived",
    leadReceivedConditionDoc,
  ),
}

const [firstCondition, ...otherConditions] = Object.values(triggerConditions)

/** Picks the trigger condition by its `type`, so an error names the fields of that type only. */
export const conditionSchema = z.discriminatedUnion("type", [
  firstCondition,
  ...otherConditions,
])
export type ConditionInput = z.infer<typeof conditionSchema>
