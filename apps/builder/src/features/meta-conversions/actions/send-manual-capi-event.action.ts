"use server"

import {
  conversationService,
  type MetaCapiManualErrorKey,
  metaCapiManualErrors,
  sendManualEvent,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { getTranslations } from "next-intl/server"
import { assertConversationAccessForCaller } from "@/lib/public-api/member-scope"
import { conversionsActionClient } from "@/lib/safe-action"
import { sendManualCapiEventSchema } from "../schema/manual-event"

const errorKeyByCode = new Map<string, MetaCapiManualErrorKey>(
  (
    Object.entries(metaCapiManualErrors) as [
      MetaCapiManualErrorKey,
      { code: string },
    ][]
  ).map(([key, { code }]) => [code, key]),
)

/**
 * Sends one Meta CAPI signal for the conversation the member has open, through
 * the inbox a composer send without `inboxId` uses. The business layer's declared refusals are re-thrown in the
 * member's language (the public API keeps the English messages and the codes).
 * A member needs the `conversions` permission, as for every other conversions
 * send; the conversation scope is checked on top of it.
 */
export const sendManualCapiEventAction = conversionsActionClient
  .inputSchema(sendManualCapiEventSchema)
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .action(async (props) => {
    const {
      bindArgsParsedInputs: [workspaceId, conversationId],
      parsedInput,
      ctx,
    } = props
    const conversation = await assertConversationAccessForCaller(
      {
        workspace: ctx.workspace,
        member: ctx.workspaceMember,
        user: ctx.user,
      },
      conversationId,
    )
    const contactInbox =
      await conversationService.resolveContactInboxForConversation({
        conversation,
        workspaceId,
      })
    try {
      return await sendManualEvent({
        workspace: ctx.workspace,
        contactInbox,
        eventName: parsedInput.eventName,
        value: parsedInput.value,
        currency: parsedInput.currency,
        orderId: parsedInput.orderId,
        email: parsedInput.email,
        phone: parsedInput.phone,
        idempotencyKey: parsedInput.idempotencyKey,
        createdById: ctx.user.id,
        conversationId: conversation.id,
      })
    } catch (error) {
      if (!(error instanceof ChatbotXException)) {
        throw error
      }
      const key = errorKeyByCode.get(error.code)
      if (!key) {
        throw error
      }
      const t = await getTranslations("metaConversions.manualSignal.errors")
      throw new ChatbotXException(t(key), error.code, error.httpStatusCode)
    }
  })
