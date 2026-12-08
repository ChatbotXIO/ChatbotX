import {
  contactCustomFieldService,
  integrationZaloPersonalService,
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

  if (step.createContact) {
    try {
      await integrationZaloPersonalService.findOrCreateContact({
        workspaceId: conversation.workspaceId,
        inboxId: account.inboxId,
        zaloUserId: found.uid,
        firstName: found.displayName || undefined,
        phoneE164: `+${normalizedPhone}`,
      })
    } catch (error) {
      logger.warn(
        { err: normalizeError(error), conversationId: conversation.id },
        "Zalo personal step could not create the found contact",
      )
    }
  }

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

  return {
    status: "success",
    result: {
      found: true,
      zaloUserId: found.uid,
      displayName: found.displayName,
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
