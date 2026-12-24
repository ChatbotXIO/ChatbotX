import type {
  ContactInboxModel,
  ContactModel,
  ConversationModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import { contactService } from "../contact/service"
import { isOriginCandidate } from "../contact-activity/origin"
import {
  type WebTouchReference,
  webTouchService,
} from "../contact-activity/web-touch"
import { resolveLastUserInputTracking } from "../contact-inbox/last-user-input"
import { contactInboxService } from "../contact-inbox/service"
import { conversationService } from "../conversation/service"
import { logger } from "../logger"

/**
 * What the webchat guest route does with a visitor message once it is stored:
 * resolve the visitor's page set, record the inbound activity (and the
 * contact's origin), reopen an archived conversation on the archive that write
 * observed, and lift a block. Shared by
 * `create-webchat-message.action.ts` and the inbox-filter chain tests, so the
 * two cannot drift. Event emission and automation start after this call.
 */
export async function recordGuestMessage(input: {
  contact: ContactModel
  contactInbox: ContactInboxModel
  conversation: ConversationModel
  /** The page set of a guest created by this very request; `undefined` for a known guest. */
  guestWebTouches: WebTouchReference[] | undefined
  message: MessageModel & {
    attachments: { fileType: string; originPath: string }[]
  }
  now: Date
  parentUrl: string | null | undefined
  storageUrl: string
}): Promise<void> {
  const {
    contact,
    contactInbox,
    conversation,
    guestWebTouches,
    message,
    now,
    parentUrl,
    storageUrl,
  } = input

  // The visitor's page set against the stored one: unchanged costs nothing,
  // a changed one is resolved here, outside the transaction that records it.
  // The full set of this message, for the contact's origin, only when it may
  // be the contact's first message: a new guest already resolved it, and
  // otherwise it is the changed set or one more read; a later message costs
  // nothing. At most one dictionary read per message.
  const { changed: webTouches, full: originWebTouches } =
    await webTouchService.resolveForMessage({
      currentUrl: parentUrl,
      knownFullSet: guestWebTouches,
      previousUrl: contactInbox.webchatParentUrl,
      wantFullSet: isOriginCandidate(conversation, message.createdAt),
      workspaceId: conversation.workspaceId,
    })

  const { trackingInvalidation, archivedAt } =
    await conversationService.recordInboundActivity({
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      contactInboxId: contactInbox.id,
      contactId: contactInbox.contactId,
      at: message.createdAt,
      contactRepliedAt: message.createdAt,
      contactLastReadAt: now,
      webTouches,
      // A new guest's landing page was read when it was created; a known
      // guest's page is read again only when it changed.
      ...(parentUrl &&
      guestWebTouches === undefined &&
      parentUrl !== contactInbox.webchatParentUrl
        ? { webClickUrl: parentUrl }
        : {}),
      origin: { conversation, webTouches: originWebTouches },
      tracking: {
        firstInteractionAt: message.createdAt,
        contactLastReadAt: now,
        lastMessageAt: message.createdAt,
        lastIncomingMessageAt: message.createdAt,
        ...resolveLastUserInputTracking({
          contentType: message.contentType,
          text: message.text,
          attachments: message.attachments,
          storageUrl,
        }),
        ...(parentUrl && {
          webchatParentUrl: parentUrl,
        }),
      },
    })
  if (trackingInvalidation) {
    await contactInboxService.invalidateTracking(trackingInvalidation)
  }

  // A new message from the visitor brings an archived conversation back to
  // the open list. Decided from the `archivedAt` read in the activity write
  // (an archive made after the caller loaded the conversation is seen), and
  // before the message is announced, like every channel.
  await conversationService.reopenOnContactMessage({
    workspaceId: conversation.workspaceId,
    conversation: { id: conversation.id, archivedAt },
    messageCreatedAt: message.createdAt,
    messageDatedByPlatform: false,
    triggerContext: {
      triggerSource: "webhook",
      triggerHandler: "createWebchatMessageAction",
      triggerType: "message_received",
    },
  })

  try {
    await contactService.unblockIfBlocked(
      { workspaceId: conversation.workspaceId, id: contactInbox.contactId },
      contact,
    )
  } catch (error) {
    logger.warn(
      { err: error, contactId: contactInbox.contactId, channel: "webchat" },
      "Auto-unblock on webchat inbound message failed",
    )
  }
}
