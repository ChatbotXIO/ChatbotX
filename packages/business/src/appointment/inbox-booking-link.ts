import type {
  ContactInboxModel,
  ConversationModel,
  UserModel,
} from "@chatbotx.io/database/types"
import {
  APPOINTMENT_INBOX_LINK_TTL_MS,
  signAppointmentWebviewTokenWithExpiry,
} from "@chatbotx.io/encryption"
import { getChannelFlowPolicy } from "@chatbotx.io/flow-config"
import type { MessageButtonTemplate } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import type { SendFrom } from "@chatbotx.io/utils/send-from"
import { normalizeError } from "universal-error-normalizer"
import { appointmentCalendarService } from "../appointment-calendar"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { messageService } from "../message/service"
import { getAppointmentSchedulingCopy } from "./copy"

// Kept out of appointment/service.ts on purpose: this module depends on the
// message service, and importing it there would create an
// appointment ↔ message import cycle.

type CreateInboxBookingLinkInput = {
  workspaceId: string
  conversation: Pick<ConversationModel, "id" | "contactId">
  contactInbox: Pick<ContactInboxModel, "id" | "inboxId" | "language">
  calendarId: string
  appUrl: string
}

export async function createInboxBookingLink(
  input: CreateInboxBookingLinkInput,
) {
  const calendar = await appointmentCalendarService.findByOrFail({
    workspaceId: input.workspaceId,
    id: input.calendarId,
  })
  if (!calendar.active) {
    throw new ChatbotXException(
      "Appointment calendar is inactive",
      "appointmentCalendarInactive",
      409,
    )
  }

  // No `channel`: nothing reads it for inbox tokens and it lengthens the URL.
  const { token, expiresAt } = await signAppointmentWebviewTokenWithExpiry(
    {
      source: "inbox",
      mode: "book",
      workspaceId: input.workspaceId,
      calendarId: calendar.id,
      contactId: input.conversation.contactId,
      conversationId: input.conversation.id,
      contactInboxId: input.contactInbox.id,
    },
    APPOINTMENT_INBOX_LINK_TTL_MS,
  )
  const pickerUrl = new URL("/booking/picker", input.appUrl)
  pickerUrl.searchParams.set("token", token)
  const url = pickerUrl.toString()
  const copy = getAppointmentSchedulingCopy(input.contactInbox)

  logger.info(
    {
      workspaceId: input.workspaceId,
      conversationId: input.conversation.id,
      calendarId: calendar.id,
      action: "createInboxBookingLink",
    },
    "Created inbox appointment booking link",
  )

  // The same message the appointmentScheduling flow step sends: a short
  // prompt with a URL button, so the long tokenised link never shows as text.
  const button: MessageButtonTemplate = {
    id: createId(),
    label: copy.bookingButton,
    buttonType: "url",
    url,
    messengerExtensions: true,
  }

  return {
    url,
    expiresAt,
    calendar: { id: calendar.id, name: calendar.name },
    content: { text: copy.bookingPrompt, button },
  }
}

/**
 * What the booking message sends on the contact's channel. Most channels get
 * the short prompt with the link in a URL button. A channel without URL
 * buttons that declares `linkButtonsInText` (Zalo personal) gets the prompt
 * and the link as text instead, so the contact still has something to tap.
 */
const buildBookingMessageInput = (props: {
  channel: string
  content: { text: string; button: MessageButtonTemplate }
  url: string
}) => {
  if (getChannelFlowPolicy(props.channel)?.linkButtonsInText) {
    return { text: `${props.content.text}\n${props.url}` }
  }
  return {
    text: props.content.text,
    // Persisted on the row (inbox bubble, Messenger button template) and
    // passed to the channel send, as a flow button message does.
    contentAttributes: {
      type: "template",
      payload: { templateType: "button", buttons: [props.content.button] },
    },
    quickReplies: [props.content.button],
  }
}

export async function sendInboxBookingLink(
  input: CreateInboxBookingLinkInput & {
    conversation: ConversationModel
    contactInbox: ContactInboxModel
    user?: Pick<UserModel, "id">
    bypassThreadControlLock?: boolean
    /** `inbox` from the builder's Inbox, `api` from the Public API (see `SendFrom`). */
    sendFrom: SendFrom
  },
) {
  const link = await createInboxBookingLink(input)

  try {
    const message = await messageService.createOutgoing({
      conversation: input.conversation,
      contactInbox: input.contactInbox,
      input: {
        ...buildBookingMessageInput({
          channel: input.contactInbox.channel,
          content: link.content,
          url: link.url,
        }),
        inboxId: input.contactInbox.inboxId,
        bypassThreadControlLock: input.bypassThreadControlLock,
      },
      user: input.user,
      sendFrom: input.sendFrom,
    })
    return { ...link, message }
  } catch (error) {
    logger.warn(
      {
        err: normalizeError(error),
        workspaceId: input.workspaceId,
        conversationId: input.conversation.id,
        calendarId: input.calendarId,
        action: "sendInboxBookingLink",
        reason: "createOutgoingFailed",
      },
      "Failed to send inbox appointment booking link",
    )
    throw error
  }
}
