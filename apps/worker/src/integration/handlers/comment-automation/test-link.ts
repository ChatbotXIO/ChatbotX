import {
  commentAutomationService,
  commentAutomationTestLinkService,
  flowService,
} from "@chatbotx.io/business"
import type { CommentReply } from "@chatbotx.io/database/partials"
import type {
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { webhookChannelOrigin } from "@chatbotx.io/events/context"
import { applySpintax } from "@chatbotx.io/utils/spintax"
import { contactVariableService } from "@chatbotx.io/variables"
import {
  IntegrationJobAction,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../../../lib/logger"
import { sendMessageWithRender } from "../../utils/message"

/**
 * Someone opened a comment automation's "Test on Messenger" link: send them
 * the private reply the automation (or the named reply rule) would send a
 * commenter, as an ordinary message in this conversation.
 *
 * The token is single-use and only trusted for what it names in Redis. It
 * must have been made for this workspace and this Page; anything else is
 * dropped. Nothing is recorded against the automation — no analytics event,
 * no reply-once slot — because no comment was answered.
 */
export async function runCommentAutomationTestRef(props: {
  token: string
  conversation: ConversationModel
  contactInbox: ContactInboxModel
}): Promise<void> {
  const { token, conversation, contactInbox } = props
  const payload = await commentAutomationTestLinkService.consume(token)
  if (!payload) {
    logger.info(
      { workspaceId: conversation.workspaceId },
      "Comment automation test link: expired or already used",
    )
    return
  }
  if (
    payload.workspaceId !== conversation.workspaceId ||
    payload.inboxId !== contactInbox.inboxId
  ) {
    logger.warn(
      {
        workspaceId: conversation.workspaceId,
        inboxId: contactInbox.inboxId,
        automationId: payload.automationId,
      },
      "Comment automation test link: opened on another workspace or Page, ignored",
    )
    return
  }

  const automation = await commentAutomationService
    .findMessengerOrFail({
      workspaceId: payload.workspaceId,
      id: payload.automationId,
    })
    .catch(() => null)
  if (!automation) {
    logger.info(
      { workspaceId: payload.workspaceId, automationId: payload.automationId },
      "Comment automation test link: automation no longer exists",
    )
    return
  }
  const reply: CommentReply | undefined = payload.replyRuleId
    ? automation.replyRules.find((rule) => rule.id === payload.replyRuleId)
        ?.privateReply
    : automation.privateReply
  if (!reply) {
    return
  }

  if (reply.type === "text" && reply.value) {
    await sendMessageWithRender(
      conversation.id,
      await renderTestText(reply.value, contactInbox),
    )
    return
  }

  if (reply.type === "flow" && reply.value) {
    const exists = await flowService.exists(payload.workspaceId, reply.value)
    if (!exists) {
      logger.info(
        { workspaceId: payload.workspaceId, flowId: reply.value },
        "Comment automation test link: the reply's flow no longer exists",
      )
      return
    }
    await integrationQueue.add(IntegrationJobAction.sendFlow, {
      type: IntegrationJobAction.sendFlow,
      data: {
        conversationId: conversation,
        contactInboxId: contactInbox,
        flowId: reply.value,
        origin: webhookChannelOrigin(),
      },
    })
  }
}

/** Spintax, then the contact's variables — the order a real private reply uses. */
async function renderTestText(
  value: string,
  contactInbox: ContactInboxModel,
): Promise<string> {
  const spun = applySpintax(value)
  try {
    const variables = await contactVariableService.getAll({
      contactId: contactInbox.contactId,
      contactInbox,
    })
    return await contactVariableService.replaceAll({ text: spun, variables })
  } catch (err) {
    logger.warn(
      { err, contactInboxId: contactInbox.id },
      "Comment automation test link: variables unavailable, sending raw text",
    )
    return spun
  }
}
