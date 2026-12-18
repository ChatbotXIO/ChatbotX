"use server"
import { conversationService } from "@chatbotx.io/business"
import {
  AttachmentUploadInvalidError,
  ChannelPostShareRefusedError,
  ChatbotXException,
} from "@chatbotx.io/business/errors"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { getTranslations } from "next-intl/server"
import { TranslationNotSentException } from "@/features/translation/lib/errors"
import { sendOutgoing } from "@/features/translation/lib/send-outgoing"
import { assertConversationAccessForCaller } from "@/lib/public-api/member-scope"
import { workspaceActionClient } from "@/lib/safe-action"
import { batchPartMarker } from "../lib/attachment-batch"
import { createMessageWithRoutingBypassRequest } from "../schema/mutation"

/** A client error status: the server refused the request, nothing was created. */
const SERVER_ERROR_STATUS_THRESHOLD = 500
const translatedWindowClosed = async (
  error: ChatbotXException,
): Promise<ChatbotXException> => {
  const t = await getTranslations()
  return new ChatbotXException(
    t("messages.messagingWindowClosed"),
    error.code,
    error.httpStatusCode,
  )
}

const refusalMessage = async (error: ChatbotXException): Promise<string> =>
  error.code === "messagingWindowClosed"
    ? (await translatedWindowClosed(error)).message
    : error.message

export const createMessageAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(createMessageWithRoutingBypassRequest.and(batchPartMarker))
  .action(async (props) => {
    const {
      bindArgsParsedInputs: [workspaceId, conversationId],
      parsedInput: { isBatchPart, ...parsedInput },
      ctx,
    } = props

    // Resolving the conversation and inbox is inside the same boundary as the
    // send: an inbox that vanished while the files uploaded is a refusal too.
    try {
      // A translated send spends a model call, so it is member-scoped like every
      // other translation action: an agent limited to assigned conversations
      // gets a 404 elsewhere. A plain send keeps its behavior.
      const conversation =
        parsedInput.translate === true
          ? await assertConversationAccessForCaller(
              {
                workspace: ctx.workspace,
                member: ctx.workspaceMember,
                user: ctx.user,
              },
              conversationId,
            )
          : await conversationService.findByOrFail({
              where: {
                id: conversationId,
                workspaceId,
              },
            })

      const contactInbox =
        await conversationService.resolveContactInboxForConversation({
          conversation,
          workspaceId,
          inboxId: parsedInput.inboxId,
        })

      return await sendOutgoing({
        workspaceId,
        conversation,
        contactInbox,
        input: parsedInput,
        user: ctx.user,
        sendFrom: "inbox",
      })
    } catch (error) {
      // Not a failed request: the composer marks the message "Translation
      // failed" (and, when translation was turned off, says so) instead of
      // showing a generic error.
      if (error instanceof TranslationNotSentException) {
        return {
          translationNotSent: {
            reason: error.reason,
            conversationTranslation: error.conversationTranslation,
          },
        }
      }
      // Not a failed request either: the composer words the refusal in the
      // agent's language from the typed reason (the message is for API clients).
      if (error instanceof ChannelPostShareRefusedError) {
        return { channelPostRefused: { reason: error.reason } }
      }
      // A send with files, or a part of a batch (the first part is text only):
      // the composer must tell "the server refused it" (the files go back to
      // the box) from "unknown" (a recovery notice), and word an unusable upload
      // by its reason. Any other send is unchanged.
      if (parsedInput.attachments !== undefined || isBatchPart === true) {
        if (error instanceof AttachmentUploadInvalidError) {
          return {
            attachmentUploadInvalid: {
              uploadId: error.uploadId,
              reason: error.reason,
            },
          }
        }
        if (
          error instanceof ChatbotXException &&
          error.httpStatusCode < SERVER_ERROR_STATUS_THRESHOLD
        ) {
          return {
            sendRefused: { message: await refusalMessage(error) },
          }
        }
      }
      // The composer shows `serverError` as is: say it in the member's language
      // (the API keeps the English `messagingWindowClosed` message).
      if (
        error instanceof ChatbotXException &&
        error.code === "messagingWindowClosed"
      ) {
        throw await translatedWindowClosed(error)
      }
      throw error
    }
  })
