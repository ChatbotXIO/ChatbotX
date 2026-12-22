import {
  contactCustomFieldService,
  conversationService,
  integrationZaloPersonalService,
  messageService,
} from "@chatbotx.io/business"
import { channelTypes } from "@chatbotx.io/database/partials"
import type {
  ZaloPersonalFindUserStepSchema,
  ZaloPersonalFriendRequestStepSchema,
} from "@chatbotx.io/flow-config"
import {
  normalizeZaloPhoneNumber,
  type ZaloPersonalAuthValue,
  integration as zaloPersonalIntegration,
} from "@chatbotx.io/integration-zalo-personal"
import { contactVariableService } from "@chatbotx.io/variables"
import { normalizeError } from "universal-error-normalizer"
import { logger } from "../../lib/logger"
import type { ExecuteStepProps } from "./flow-utils"
import type { ExecuteStepResult } from "./step"

type StepProps<T> = ExecuteStepProps<T>

const failed = (
  errorMessage: string,
  result: unknown = null,
): ExecuteStepResult => ({
  status: "error",
  result,
  errorMessage,
})

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** Fills `{{variables}}` of the contact running the flow into `text`. */
const renderText = async <T>(
  props: StepProps<T>,
  text: string,
): Promise<string> => {
  if (!text.includes("{{")) {
    return text.trim()
  }
  const variables = await contactVariableService.getAll({
    contactId: props.conversation.contactId,
    contactInbox: props.contactInbox,
    conversation: props.conversation,
    sentByUserId: props.sentByUserId,
  })
  return (await contactVariableService.replaceAll({ text, variables })).trim()
}

/**
 * The personal Zalo account a step works with: the inbox it names, or the
 * conversation's own inbox when it names none. `null` when there is none, or
 * the inbox is not a connected personal Zalo account of this workspace.
 */
const loadAccount = async <T>(
  props: StepProps<T>,
  inboxId: string | null,
): Promise<{ inboxId: string; auth: ZaloPersonalAuthValue } | null> => {
  const resolvedInboxId =
    inboxId ??
    (props.contactInbox.channel === channelTypes.enum.zaloPersonal
      ? props.contactInbox.inboxId
      : null)
  if (!resolvedInboxId) {
    return null
  }
  try {
    const row = await integrationZaloPersonalService.findByInboxIdForWorkspace({
      inboxId: resolvedInboxId,
      workspaceId: props.conversation.workspaceId,
    })
    return { inboxId: row.inboxId, auth: row.auth as ZaloPersonalAuthValue }
  } catch {
    return null
  }
}

/** A field that was deleted since the flow was built is skipped, not fatal. */
const saveField = async <T>(
  props: StepProps<T>,
  fieldId: string | null,
  value: string | null,
): Promise<void> => {
  if (!(fieldId && value)) {
    return
  }
  try {
    await contactCustomFieldService.setValues({
      workspaceId: props.conversation.workspaceId,
      contactId: props.conversation.contactId,
      fields: [{ customFieldId: fieldId, value }],
    })
  } catch (error) {
    logger.warn(
      {
        err: normalizeError(error),
        fieldId,
        conversationId: props.conversation.id,
      },
      "Zalo personal step could not save a field",
    )
  }
}

/**
 * The found user as a contact of the account's inbox (an existing one is
 * reused). `null` when it could not be created: logged, never fatal.
 */
const createFoundContact = async (
  props: StepProps<ZaloPersonalFindUserStepSchema>,
  found: {
    inboxId: string
    zaloUserId: string
    displayName: string | null
    phoneE164: string
  },
): Promise<string | null> => {
  try {
    const { contactId } =
      await integrationZaloPersonalService.findOrCreateContact({
        workspaceId: props.conversation.workspaceId,
        inboxId: found.inboxId,
        zaloUserId: found.zaloUserId,
        firstName: found.displayName || undefined,
        displayName: found.displayName || undefined,
        phoneE164: found.phoneE164,
      })
    return contactId
  } catch (error) {
    logger.warn(
      { err: normalizeError(error), conversationId: props.conversation.id },
      "Zalo personal step could not create the found contact",
    )
    return null
  }
}

/**
 * Sends the step's message to the found user, into their own conversation on
 * the Zalo personal inbox, the way an order notification reaches a contact:
 * it shows in the Inbox, and a send Zalo refuses is removed and logged to the
 * Error Log (`sendFrom: "api"`). Variables are filled from the contact
 * running the flow. `false` when nothing was queued: logged, never fatal.
 */
const sendMessageToFoundContact = async (
  props: StepProps<ZaloPersonalFindUserStepSchema>,
  target: { inboxId: string; contactId: string },
): Promise<boolean> => {
  const { conversation } = props
  const text = await renderText(props, props.step.message)
  if (!text) {
    return false
  }
  try {
    const found = await conversationService.resolveContactInboxForSend({
      workspaceId: conversation.workspaceId,
      contactId: target.contactId,
      inboxId: target.inboxId,
    })
    await messageService.createOutgoing({
      conversation: found.conversation,
      contactInbox: found.contactInbox,
      input: { text },
      sendFrom: "api",
    })
    return true
  } catch (error) {
    logger.warn(
      { err: normalizeError(error), conversationId: conversation.id },
      "Zalo personal step could not message the found user",
    )
    return false
  }
}

/**
 * Find/Add ZaloUser. Success = a Zalo user owns the number (then the optional
 * extras run; one failing never changes the branch); error = none does, the
 * number is not valid, there is no account to search with, or Zalo refused.
 */
export async function zaloPersonalFindUser(
  props: StepProps<ZaloPersonalFindUserStepSchema>,
): Promise<ExecuteStepResult> {
  const { step, conversation } = props
  const account = await loadAccount(props, step.inboxId)
  if (!account) {
    return failed("No connected Zalo personal account to search with")
  }
  const phoneNumber = await renderText(props, step.phoneNumber)
  const normalizedPhone = normalizeZaloPhoneNumber(phoneNumber)
  if (!normalizedPhone) {
    return failed("The phone number is empty or not valid", { found: false })
  }

  let found: Awaited<
    ReturnType<typeof zaloPersonalIntegration.actions.findUserByPhone>
  >
  try {
    found = await zaloPersonalIntegration.runAction("findUserByPhone", {
      auth: account.auth,
      phoneNumber: normalizedPhone,
    })
  } catch (error) {
    logger.warn(
      { err: normalizeError(error), conversationId: conversation.id },
      "Zalo personal phone lookup failed",
    )
    return failed(`Zalo lookup failed: ${describeError(error)}`)
  }
  if (!found) {
    return failed("No Zalo user uses this phone number", { found: false })
  }

  await saveField(props, step.zaloUserIdFieldId, found.uid)
  await saveField(props, step.zaloNameFieldId, found.displayName)
  await saveField(props, step.zaloAvatarFieldId, found.avatar)

  // Sending needs the contact too: the message lives in its conversation.
  const zaloContactId =
    step.createContact || step.sendMessage
      ? await createFoundContact(props, {
          inboxId: account.inboxId,
          zaloUserId: found.uid,
          displayName: found.displayName,
          phoneE164: `+${normalizedPhone}`,
        })
      : null

  if (step.addFriend) {
    const message = await renderText(props, step.friendRequestMessage)
    if (message) {
      try {
        await zaloPersonalIntegration.runAction("sendFriendRequest", {
          auth: account.auth,
          userId: found.uid,
          message,
        })
      } catch (error) {
        // Often "already friends" or a request already pending: the user was
        // still found, so the branch stays success.
        logger.warn(
          { err: normalizeError(error), conversationId: conversation.id },
          "Zalo personal friend request from Find/Add ZaloUser failed",
        )
      }
    }
  }

  const messageSent =
    step.sendMessage && zaloContactId
      ? await sendMessageToFoundContact(props, {
          inboxId: account.inboxId,
          contactId: zaloContactId,
        })
      : false

  return {
    status: "success",
    result: {
      found: true,
      zaloUserId: found.uid,
      displayName: found.displayName,
      ...(step.sendMessage && { messageSent }),
    },
  }
}

/**
 * ZaloUser Request Friend, from the conversation's personal Zalo account.
 * Success = Zalo accepted the request.
 */
export async function zaloPersonalFriendRequest(
  props: StepProps<ZaloPersonalFriendRequestStepSchema>,
): Promise<ExecuteStepResult> {
  const { step, contactInbox, conversation } = props
  if (contactInbox.channel !== channelTypes.enum.zaloPersonal) {
    return failed("This flow is not running on a Zalo personal conversation")
  }
  const account = await loadAccount(props, null)
  if (!account) {
    return failed(
      "The Zalo personal account of this conversation is not connected",
    )
  }
  const userId =
    step.target === "currentContact"
      ? contactInbox.sourceId
      : await renderText(props, step.zaloUserId)
  if (!userId) {
    return failed("No Zalo user id to send the request to")
  }
  const message = await renderText(props, step.message)
  if (!message) {
    return failed("The friend request message is empty")
  }
  try {
    await zaloPersonalIntegration.runAction("sendFriendRequest", {
      auth: account.auth,
      userId,
      message,
    })
    return { status: "success", result: { zaloUserId: userId } }
  } catch (error) {
    logger.warn(
      { err: normalizeError(error), conversationId: conversation.id },
      "Zalo personal friend request failed",
    )
    return failed(`Zalo refused the friend request: ${describeError(error)}`)
  }
}
