import {
  type TriggerAction,
  type TriggerEventType,
  triggerActions,
  triggerEventTypes,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactNode, useMemo } from "react"
import { isPipelineItemEventType } from "@/features/conditions/schema/pipeline-item"

export const BaseEditor = ({
  conditionType,
  actionType,
  onRemove,
  children,
}: {
  conditionType?: TriggerEventType
  actionType?: TriggerAction
  children: ReactNode
  onRemove: () => void
}) => {
  const t = useTranslations()

  const conditionLabel = useMemo(() => {
    // Every pipeline event is labelled the same way; listed once, in its schema.
    if (isPipelineItemEventType(conditionType)) {
      return t(`trigger.conditions.${conditionType}`)
    }
    switch (conditionType) {
      case triggerEventTypes.enum.tagApplied:
        return t("trigger.conditions.tagApplied")
      case triggerEventTypes.enum.tagRemoved:
        return t("trigger.conditions.tagRemoved")
      case triggerEventTypes.enum.customFieldValueChanged:
        return t("trigger.conditions.customFieldValueChanged")
      case triggerEventTypes.enum.dateTimeBasedTrigger:
        return t("trigger.conditions.dateTimeBasedTrigger")
      case triggerEventTypes.enum.conversationTransferredToHuman:
        return t("trigger.conditions.conversationTransferredToHuman")
      case triggerEventTypes.enum.conversationTransferredToBot:
        return t("trigger.conditions.conversationTransferredToBot")
      case triggerEventTypes.enum.newContact:
        return t("trigger.conditions.newContact")
      case triggerEventTypes.enum.contactInfoUpdated:
        return t("trigger.conditions.contactInfoUpdated")
      case triggerEventTypes.enum.contactUnsubscribedFormBroadcast:
        return t("trigger.conditions.contactUnsubscribedFormBroadcast")
      case triggerEventTypes.enum.archived:
        return t("trigger.conditions.archived")
      case triggerEventTypes.enum.followUp:
        return t("trigger.conditions.followUp")
      case triggerEventTypes.enum.conversationAssigned:
        return t("trigger.conditions.conversationAssigned")
      case triggerEventTypes.enum.conversationUnassigned:
        return t("trigger.conditions.conversationUnassigned")
      case triggerEventTypes.enum.incomingCall:
        return t("trigger.conditions.incomingCall")
      case triggerEventTypes.enum.missedAudioCall:
        return t("trigger.conditions.missedAudioCall")
      case triggerEventTypes.enum.callEnded:
        return t("trigger.conditions.callEnded")
      case triggerEventTypes.enum.callRecorded:
        return t("trigger.conditions.callRecorded")
      case triggerEventTypes.enum.callTranscribed:
        return t("trigger.conditions.callTranscribed")
      case triggerEventTypes.enum.subscribedToSequence:
        return t("trigger.conditions.subscribedToSequence")
      case triggerEventTypes.enum.unsubscribedFromSequence:
        return t("trigger.conditions.unsubscribedFromSequence")
      case triggerEventTypes.enum.shoppingCartSent:
        return t("trigger.conditions.shoppingCartSent")
      case triggerEventTypes.enum.userAskedAboutProduct:
        return t("trigger.conditions.userAskedAboutProduct")
      case triggerEventTypes.enum.cartAbandoned:
        return t("trigger.conditions.cartAbandoned")
      case triggerEventTypes.enum.newOrder:
        return t("trigger.conditions.newOrder")
      case triggerEventTypes.enum.channelOrderCreated:
        return t("trigger.conditions.channelOrderCreated")
      case triggerEventTypes.enum.orderAccepted:
        return t("trigger.conditions.orderAccepted")
      case triggerEventTypes.enum.orderShipped:
        return t("trigger.conditions.orderShipped")
      case triggerEventTypes.enum.orderConcluded:
        return t("trigger.conditions.orderConcluded")
      case triggerEventTypes.enum.orderCancelled:
        return t("trigger.conditions.orderCancelled")
      case triggerEventTypes.enum.orderPaid:
        return t("trigger.conditions.orderPaid")
      case triggerEventTypes.enum.orderRefunded:
        return t("trigger.conditions.orderRefunded")
      case triggerEventTypes.enum.categoryAddedToCart:
        return t("trigger.conditions.categoryAddedToCart")
      case triggerEventTypes.enum.productAddedToCart:
        return t("trigger.conditions.productAddedToCart")
      case triggerEventTypes.enum.productRemovedFromCart:
        return t("trigger.conditions.productRemovedFromCart")
      case triggerEventTypes.enum.productOrdered:
        return t("trigger.conditions.productOrdered")
      case triggerEventTypes.enum.contactReferredANewContact:
        return t("trigger.conditions.contactReferredANewContact")
      case triggerEventTypes.enum.contactReferredExistingContact:
        return t("trigger.conditions.contactReferredExistingContact")
      case triggerEventTypes.enum.contactBlockedBot:
        return t("trigger.conditions.contactBlockedBot")
      case triggerEventTypes.enum.contactUnblockedBot:
        return t("trigger.conditions.contactUnblockedBot")
      case triggerEventTypes.enum.contactCommentedOnPost:
        return t("trigger.conditions.contactCommentedOnPost")
      case triggerEventTypes.enum.contactFirstCommentedOnPost:
        return t("trigger.conditions.contactFirstCommentedOnPost")
      case triggerEventTypes.enum.leadReceived:
        return t("trigger.conditions.leadReceived")
      default:
        break
    }
  }, [conditionType, t])

  const actionLabel = useMemo(() => {
    switch (actionType) {
      case triggerActions.enum.addTag:
        return t("trigger.actions.addTag")
      case triggerActions.enum.removeTag:
        return t("trigger.actions.removeTag")
      case triggerActions.enum.addSequence:
        return t("flows.actions.subscribeSequence")
      case triggerActions.enum.removeSequence:
        return t("flows.actions.unsubscribeSequence")
      case triggerActions.enum.setCustomField:
        return t("trigger.actions.setCustomField")
      case triggerActions.enum.clearCustomField:
        return t("trigger.actions.clearCustomField")
      case triggerActions.enum.startAnotherFlow:
        return t("trigger.actions.startAnotherFlow")
      case triggerActions.enum.startExternalStep:
        return t("trigger.actions.startExternalStep")
      case triggerActions.enum.transferConversationToHuman:
        return t("trigger.actions.transferConversationToHuman")
      case triggerActions.enum.sendMetaCapiEvent:
        return t("trigger.actions.sendMetaCapiEvent")
      case triggerActions.enum.sendGoogleAdsConversion:
        return t("trigger.actions.sendGoogleAdsConversion")
      case triggerActions.enum.runGoogleSheet:
        return "Google Sheets"
      case triggerActions.enum.pipeline:
        return t("flows.actions.pipeline")
      default:
        break
    }
  }, [actionType, t])

  const label = conditionLabel || actionLabel
  return (
    <Card className="group relative">
      <CardHeader>
        <CardTitle>{label}</CardTitle>
        <Button
          // Shown on hover, on keyboard focus, and always on touch screens,
          // where hover never fires and the button would be unreachable.
          className="absolute end-0 top-0 pointer-coarse:block hidden hover:bg-red hover:text-destructive group-focus-within:block group-hover:block"
          onClick={onRemove}
          type="button"
          variant="ghost"
        >
          <XIcon />
        </Button>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}
