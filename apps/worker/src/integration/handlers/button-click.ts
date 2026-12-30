import type {
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { emit } from "@chatbotx.io/event-bus"
import {
  type ClickSource,
  type ClickType,
  decodeButtonPayload,
  decodeTemplateFlowToken,
  flowEventTypeSchema,
  namesClickSource,
} from "@chatbotx.io/flow-config"
import { IntegrationJobAction } from "@chatbotx.io/worker-config"

type ButtonClick = {
  /** The job that carried the tap. A delivery-status run is not a tap. */
  webhookType?: string
  conversation: Pick<ConversationModel, "id" | "workspaceId" | "contactId">
  /** Always the contact inbox the tap arrived on, never one named by the payload. */
  contactInbox: Pick<ContactInboxModel, "id" | "channel">
  clickType: ClickType
  source: ClickSource
  flowId?: string
  buttonId?: string
  /**
   * Set when the tap was placed on a node of a flow. Without it the click only
   * credits its source, so it is dropped when it names none.
   */
  nodeId?: string
}

/**
 * The one place a tapped button is reported as `flow:clicked`.
 *
 * A broadcast keeps one `clickedAt` per recipient, so reporting a tap again
 * after a job retry does not raise its count.
 */
export async function emitButtonClick(click: ButtonClick): Promise<void> {
  const { conversation, contactInbox, source } = click
  if (click.webhookType === IntegrationJobAction.messageStatus) {
    return
  }
  if (click.nodeId === undefined && !namesClickSource(source)) {
    return
  }

  await emit(flowEventTypeSchema.enum["flow:clicked"], {
    nodeId: click.nodeId,
    context: {
      workspaceId: conversation.workspaceId,
      contactId: conversation.contactId,
      conversationId: conversation.id,
      channel: contactInbox.channel,
      contactInboxId: contactInbox.id,
    },
    action: {
      flowId: click.flowId,
      buttonId: click.buttonId,
      broadcastId: source.broadcastId,
      sequenceStepId: source.sequenceStepId ?? "",
      commentAutomationId: source.commentAutomationId,
      clickType: click.clickType,
    },
    occurredAt: new Date(),
  })
}

type ReceivedDelivery = {
  /** The token of a template Flow, when the delivery carries its answers. */
  submittedFlowToken: string | null | undefined
  flowlessPostbackSource: ClickSource | null
  flowlessQuickReplySource: ClickSource | null
  /** Flow actions no flow job will run. */
  postbackAction: string | null
  quickReplyAction: string | null
}

const sourceOfFlowAction = (action: string | null): ClickSource | null =>
  action ? decodeButtonPayload(action) : null

/** The tap an inbound delivery reports when no flow job reports it. */
export const readReceivedButtonClick = (
  delivery: ReceivedDelivery,
): Pick<ButtonClick, "clickType" | "source"> | null => {
  const postbackSource =
    decodeTemplateFlowToken(delivery.submittedFlowToken) ??
    delivery.flowlessPostbackSource ??
    sourceOfFlowAction(delivery.postbackAction)
  if (postbackSource) {
    return { clickType: "button", source: postbackSource }
  }

  const quickReplySource =
    delivery.flowlessQuickReplySource ??
    sourceOfFlowAction(delivery.quickReplyAction)
  return quickReplySource
    ? { clickType: "quick_reply", source: quickReplySource }
    : null
}
