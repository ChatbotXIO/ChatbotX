import type { TriggerEventType } from "@chatbotx.io/database/partials"
import z from "zod"
import { contactInfoUpdated } from "./contact-info-updated"
import { customFieldValueChanged } from "./custom-field-value-changed"
import { dateTimeBasedTrigger } from "./date-time-based-trigger"
import { triggerConditionDocs, withConditionDocs } from "./docs"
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
} satisfies Record<TriggerEventType, z.ZodType>

const documentConditions = <T extends Record<TriggerEventType, z.ZodType>>(
  conditions: T,
): T =>
  Object.fromEntries(
    // In the docs table's (grouped) order: the docs page lists them that way.
    (Object.keys(triggerConditionDocs) as TriggerEventType[]).map((type) => [
      type,
      withConditionDocs(conditions[type], type, triggerConditionDocs[type]),
    ]),
  ) as T

/** Every trigger condition, each named in the API docs by its `title`. */
export const allConditions = documentConditions(undocumentedConditions)

const [firstCondition, ...otherConditions] = Object.values(allConditions)

/** Picks the condition by its `type`, so an error names the fields of that type only. */
export const conditionSchema = z.discriminatedUnion("type", [
  firstCondition,
  ...otherConditions,
])
export type ConditionInput = z.infer<typeof conditionSchema>
