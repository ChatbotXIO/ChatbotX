import {
  contactInboxService,
  contactService,
  conversationService,
  inboxTeamService,
  listOnShiftUserIds,
  workspaceMemberService,
} from "@chatbotx.io/business"
import { requestThreadControlAction } from "@chatbotx.io/channel-registry/thread-control"
import { gte, type SQL } from "@chatbotx.io/database/client"
import { channelTypes } from "@chatbotx.io/database/partials"
import { conversationModel } from "@chatbotx.io/database/schema"
import {
  type ArchiveConversationStepSchema,
  type AssignConversationStepSchema,
  AutoAssignConversationRule,
  type AutoAssignConversationStepSchema,
  type BlockContactStepSchema,
  type DisableBotStepSchema,
  type EnableBotStepSchema,
  type FollowConversationStepSchema,
  isBulkOutboundMetadata,
  isProactiveOutboundMetadata,
  type MarkConversationAsReadStepSchema,
  type MarkConversationAsUnreadStepSchema,
  normalizeDialablePhoneNumber,
  type ThreadControlStepSchema,
  TYPING_STEP_MAX_SECONDS,
  TYPING_STEP_MIN_SECONDS,
  type TypingStepSchema,
  type UnarchiveConversationStepSchema,
  type UnassignConversationStepSchema,
  type UnfollowConversationStepSchema,
  type VoiceHangUpStepSchema,
  type VoiceTransferCallStepSchema,
} from "@chatbotx.io/flow-config"
import { resolveContactVariablesDeep } from "@chatbotx.io/variables"
import { subHours } from "date-fns"
import {
  resolveWhatsappMessageSourceId,
  sendTypingToChannel,
} from "../../chat/handlers/send-message"
import {
  cancelTypingRefreshes,
  planTypingRefreshes,
  scheduleTypingRefreshes,
} from "../../chat/typing-indicator-schedule"
import { logger } from "../../lib/logger"
import { resolveIntegrationContextFromContactInbox } from "../../services/integrations"
import { durableFlowIdentityHash } from "../flow-execution-key"
import type { ExecuteStepProps } from "./flow"
import type { ExecuteStepResult } from "./step"

/** Resolves `{{variables}}` in the step's note; a plain note costs no query. */
const resolveHandoverNote = async (
  note: string | undefined,
  source: Pick<
    ExecuteStepProps<ThreadControlStepSchema>,
    "conversation" | "contactInbox"
  >,
): Promise<string | undefined> => {
  if (!note) {
    return
  }
  const { text } = await resolveContactVariablesDeep(
    source.conversation.contactId,
    { text: note },
    source,
  )
  return text.trim() || undefined
}

/**
 * Releases or passes the conversation's routing thread. A channel with no
 * routing support, a channel refusal (e.g. we no longer own the thread) or any
 * other failure follows the step's Error path with the reason, so a flow can
 * branch on it; the step never throws into a retry.
 */
export async function stepThreadControl({
  conversation,
  contactInbox,
  step,
}: ExecuteStepProps<ThreadControlStepSchema>): Promise<ExecuteStepResult> {
  try {
    // The target role and the note only exist for a pass; a step switched back
    // to release may still carry them, so they are never forwarded then.
    const isPass = step.action === "pass"
    const metadata = isPass
      ? await resolveHandoverNote(step.metadata, { conversation, contactInbox })
      : undefined
    await requestThreadControlAction({
      workspaceId: conversation.workspaceId,
      contactInboxId: contactInbox.id,
      conversationId: conversation.id,
      action: step.action,
      targetRole: isPass ? step.targetRole : undefined,
      metadata,
    })
    return { status: "success", result: undefined }
  } catch (err) {
    logger.warn(
      { err, contactInboxId: contactInbox.id, action: step.action },
      "Thread control step failed",
    )
    return {
      status: "error",
      errorMessage: err instanceof Error ? err.message : String(err),
      result: undefined,
    }
  }
}

export async function stepBlockContact({
  conversation,
}: ExecuteStepProps<BlockContactStepSchema>) {
  // `block` → `update` adds `findByIdOrFail` + `emitContactInfoChangeEvents` +
  // cache invalidation the raw write lacked — a deliberate behavior change;
  // called out in the PR body.
  await contactService.block({
    workspaceId: conversation.workspaceId,
    id: conversation.contactId,
  })
}

export async function stepArchiveConversation({
  conversation,
}: ExecuteStepProps<ArchiveConversationStepSchema>) {
  await conversationService.updateArchived({
    workspaceId: conversation.workspaceId,
    conversations: [conversation],
    archivedAt: new Date(),
    triggerContext: {
      triggerSource: "worker",
      triggerHandler: "stepArchiveConversation",
      triggerType: "flow_action",
    },
  })
}

export async function stepUnarchiveConversation({
  conversation,
}: ExecuteStepProps<UnarchiveConversationStepSchema>) {
  await conversationService.updateArchived({
    workspaceId: conversation.workspaceId,
    conversations: [conversation],
    archivedAt: null,
    triggerContext: {
      triggerSource: "worker",
      triggerHandler: "stepUnarchiveConversation",
      triggerType: "flow_action",
    },
  })
}

export async function stepAssignConversation({
  conversation,
  isBulkBroadcast,
  metadata,
  step,
}: ExecuteStepProps<AssignConversationStepSchema>) {
  await conversationService.assignOneOrSkip({
    workspaceId: conversation.workspaceId,
    conversation,
    assignedId: step.assignedId,
    silent: isBulkOutboundMetadata(metadata, isBulkBroadcast),
    triggerContext: {
      triggerSource: "worker",
      triggerHandler: "stepAssignConversation",
      triggerType: "flow_action",
    },
  })
}

/**
 * Keeps only the candidates currently on shift. When none is on shift and no
 * team is a candidate, the full list is returned unchanged, so this feature
 * never leaves a conversation unassigned.
 */
async function preferOnShiftUsers(props: {
  workspaceId: string
  conversationId: string
  users: { userId: string }[]
  fallBackToAllUsers: boolean
}): Promise<{ userId: string }[]> {
  const { workspaceId, conversationId, users, fallBackToAllUsers } = props
  if (users.length === 0) {
    return users
  }
  const onShift = await listOnShiftUserIds({
    workspaceId,
    userIds: users.map((user) => user.userId),
    at: new Date(),
  })
  const onShiftUsers = users.filter((user) => onShift.has(user.userId))
  if (onShiftUsers.length === users.length) {
    return users
  }
  if (onShiftUsers.length === 0 && fallBackToAllUsers) {
    return users
  }
  logger.debug(
    {
      workspaceId,
      conversationId,
      skippedOffShift: users.length - onShiftUsers.length,
    },
    "Auto assign skipped off-shift agents",
  )
  return onShiftUsers
}

export async function stepAutoAssignConversation({
  conversation,
  step,
}: ExecuteStepProps<AutoAssignConversationStepSchema>): Promise<ExecuteStepResult> {
  if (step.assignedIds.length === 0) {
    return {
      status: "error",
      errorMessage: "No assignees configured",
      result: undefined,
    }
  }

  const userIds: string[] = []
  const inboxTeamIds: string[] = []
  for (const id of step.assignedIds) {
    if (id.startsWith("u_")) {
      userIds.push(id.slice(2))
    } else if (id.startsWith("t_")) {
      inboxTeamIds.push(id.slice(2))
    }
  }

  const filterConversationConditions: SQL[] = []
  switch (step.rule) {
    case AutoAssignConversationRule.LAST_HOUR: {
      filterConversationConditions.push(
        gte(conversationModel.createdAt, subHours(new Date(), 1)),
      )
      break
    }
    case AutoAssignConversationRule.LAST_8HOURS: {
      filterConversationConditions.push(
        gte(conversationModel.createdAt, subHours(new Date(), 8)),
      )
      break
    }
    case AutoAssignConversationRule.LAST_24HOURS: {
      filterConversationConditions.push(
        gte(conversationModel.createdAt, subHours(new Date(), 24)),
      )
      break
    }
    default:
      break
  }

  const allocation: Record<
    string,
    {
      assignedUserId: string | null
      assignedInboxTeamId: string | null
      count: number
    }
  > = {}

  let requiredInboxTeams: { id: string }[] = []
  if (inboxTeamIds.length > 0) {
    requiredInboxTeams = await inboxTeamService.listExistingIds({
      workspaceId: conversation.workspaceId,
      ids: inboxTeamIds,
    })
  }

  let requiredUsers: { userId: string }[] = []
  if (userIds.length > 0) {
    requiredUsers = await workspaceMemberService.listExistingUserIds({
      workspaceId: conversation.workspaceId,
      userIds,
    })
    requiredUsers = await preferOnShiftUsers({
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      users: requiredUsers,
      // A team is always available, so off-shift users are dropped when one can
      // take the conversation; only users-only candidates fall back to everyone.
      fallBackToAllUsers: requiredInboxTeams.length === 0,
    })
    for (const u of requiredUsers) {
      allocation[`u_${u.userId}`] = {
        assignedUserId: u.userId,
        assignedInboxTeamId: null,
        count: 0,
      }
    }
  }

  // Teams are added after users so a tie on load keeps picking a user first.
  for (const t of requiredInboxTeams) {
    allocation[`t_${t.id}`] = {
      assignedUserId: null,
      assignedInboxTeamId: t.id,
      count: 0,
    }
  }

  if (Object.keys(allocation).length === 0) {
    return {
      status: "error",
      errorMessage: "No eligible agents found for allocation",
      result: undefined,
    }
  }

  const conversationCount = await conversationService.countByAssignee({
    workspaceId: conversation.workspaceId,
    filterConditions: filterConversationConditions,
    userIds: requiredUsers.map((r) => r.userId),
    inboxTeamIds: requiredInboxTeams.map((r) => r.id),
  })
  for (const cc of conversationCount) {
    if (cc.assignedUserId && allocation[`u_${cc.assignedUserId}`]) {
      allocation[`u_${cc.assignedUserId}`].count = cc.conversationsCount
    }

    if (cc.assignedInboxTeamId && allocation[`t_${cc.assignedInboxTeamId}`]) {
      allocation[`t_${cc.assignedInboxTeamId}`].count = cc.conversationsCount
    }
  }

  let smallestCount = Number.POSITIVE_INFINITY
  let smallestKey = ""
  for (const aa in allocation) {
    if (smallestCount > allocation[aa].count) {
      smallestKey = aa
      smallestCount = allocation[aa].count
    }
  }

  await conversationService.updateAssignment({
    workspaceId: conversation.workspaceId,
    conversations: [conversation],
    assignedUserId: allocation[smallestKey].assignedUserId,
    assignedInboxTeamId: allocation[smallestKey].assignedInboxTeamId,
    triggerContext: {
      triggerSource: "worker",
      triggerHandler: "stepAutoAssignConversation",
      triggerType: "flow_action",
    },
  })

  return { status: "success", result: undefined }
}

export async function stepUnassignConversation({
  conversation,
  isBulkBroadcast,
  metadata,
}: ExecuteStepProps<UnassignConversationStepSchema>) {
  await conversationService.updateAssignment({
    workspaceId: conversation.workspaceId,
    conversations: [conversation],
    assignedUserId: null,
    assignedInboxTeamId: null,
    silent: isBulkOutboundMetadata(metadata, isBulkBroadcast),
    triggerContext: {
      triggerSource: "worker",
      triggerHandler: "stepUnassignConversation",
      triggerType: "flow_action",
    },
  })
}

export async function stepMarkConversationAsUnread({
  conversation,
  isBulkBroadcast,
  metadata,
}: ExecuteStepProps<MarkConversationAsUnreadStepSchema>) {
  await conversationService.markUnread({
    workspaceId: conversation.workspaceId,
    id: conversation.id,
    silent: isBulkOutboundMetadata(metadata, isBulkBroadcast),
  })
}

// Channels whose "Seen" receipt the Mark Read step sends. Explicit on purpose:
// the `api` channel also implements `agentMarkAsRead` but is out of scope, so
// "has a handler" is not the right test.
const READ_RECEIPT_CHANNELS: ReadonlySet<string> = new Set([
  channelTypes.enum.messenger,
  channelTypes.enum.instagram,
  channelTypes.enum.whatsapp,
])

// Shared by the Mark Read receipt and the Typing step: a step's props carry
// the flow's current contactInbox, but not every trigger sets one (e.g. an
// automation firing outside a message context), so fall back to the
// contact's most recently active one.
async function resolveContactInbox(
  contactInbox: Awaited<
    ReturnType<typeof contactInboxService.findRecentByContactId>
  >,
  workspaceId: string,
  contactId: string,
) {
  return (
    contactInbox ||
    (await contactInboxService.findRecentByContactId({
      workspaceId,
      contactId,
    }))
  )
}

export async function stepMarkConversationAsRead(
  props: ExecuteStepProps<MarkConversationAsReadStepSchema>,
) {
  const { conversation } = props

  await conversationService.updateReadStatus({
    workspaceId: conversation.workspaceId,
    id: conversation.id,
    agentLastReadAt: new Date(),
  })

  // Comment threads (`sourceId` = post id) are not a DM the contact opened.
  if (conversation.sourceId !== null) {
    return
  }

  await sendReadReceipt(props)
}

/** Best-effort channel "Seen" receipt: never throws, the flow continues. */
async function sendReadReceipt(
  props: ExecuteStepProps<MarkConversationAsReadStepSchema>,
) {
  const { conversation } = props
  let channel: string | undefined

  try {
    const contactInbox = await resolveContactInbox(
      props.contactInbox,
      conversation.workspaceId,
      conversation.contactId,
    )
    if (!contactInbox) {
      return
    }
    channel = contactInbox.channel
    if (!READ_RECEIPT_CHANNELS.has(contactInbox.channel)) {
      return
    }

    const isWhatsapp = contactInbox.channel === channelTypes.enum.whatsapp
    const messageSourceId = await resolveWhatsappMessageSourceId({
      conversation,
      contactInbox,
    })
    if (isWhatsapp && !messageSourceId) {
      logger.debug(
        {
          workspaceId: conversation.workspaceId,
          conversationId: conversation.id,
        },
        "stepMarkConversationAsRead: no incoming WhatsApp message to mark read",
      )
      return
    }

    const { integration, ctx } =
      await resolveIntegrationContextFromContactInbox({
        workspaceId: conversation.workspaceId,
        contactInbox,
      })

    await integration.runChannelHandler("conversation", "agentMarkAsRead", {
      ctx,
      data: { contact: contactInbox, messageSourceId },
    })
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        channel,
      },
      "stepMarkConversationAsRead: channel receipt failed",
    )
  }
}

/** Ends the live voice call; other channels have nothing to hang up. */
export async function stepVoiceHangUp({
  conversation,
  contactInbox,
}: ExecuteStepProps<VoiceHangUpStepSchema>): Promise<void> {
  if (contactInbox.channel !== channelTypes.enum.voice) {
    return
  }

  try {
    const { integration, ctx } =
      await resolveIntegrationContextFromContactInbox({
        workspaceId: conversation.workspaceId,
        contactInbox,
      })

    await integration.runChannelHandler("conversation", "hangUpCall", {
      ctx,
      data: { contact: contactInbox },
    })
  } catch (error) {
    logger.warn(
      {
        err: error,
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
      },
      "stepVoiceHangUp: hang up failed",
    )
  }
}

/**
 * Transfers the live voice call to the step's number (its `{{variables}}`
 * resolved, then checked as a complete international number); other channels
 * have no call to transfer. An invalid number transfers nothing.
 */
export async function stepVoiceTransferCall({
  conversation,
  contactInbox,
  step,
  appointmentId,
  sentByUserId,
}: ExecuteStepProps<VoiceTransferCallStepSchema>): Promise<void> {
  if (contactInbox.channel !== channelTypes.enum.voice) {
    return
  }

  const logContext = {
    workspaceId: conversation.workspaceId,
    conversationId: conversation.id,
    stepId: step.id,
  }

  try {
    const resolvedNumber = await resolveContactVariablesDeep(
      conversation.contactId,
      step.phoneNumber,
      {
        contactInbox,
        conversation,
        ...(appointmentId ? { appointmentId } : {}),
        ...(sentByUserId ? { sentByUserId } : {}),
      },
    )
    const phoneNumber = normalizeDialablePhoneNumber(resolvedNumber)
    if (!phoneNumber) {
      logger.warn(
        logContext,
        "stepVoiceTransferCall: the number is not a valid international number",
      )
      return
    }

    const { integration, ctx } =
      await resolveIntegrationContextFromContactInbox({
        workspaceId: conversation.workspaceId,
        contactInbox,
      })

    await integration.runChannelHandler("conversation", "transferCall", {
      ctx,
      data: { contact: contactInbox, phoneNumber },
    })
  } catch (error) {
    logger.warn(
      { err: error, ...logContext },
      "stepVoiceTransferCall: transfer failed",
    )
  }
}

export async function stepFollowConversation({
  conversation,
}: ExecuteStepProps<FollowConversationStepSchema>) {
  await conversationService.updateFollowed({
    workspaceId: conversation.workspaceId,
    id: conversation.id,
    contactId: conversation.contactId,
    followed: true,
    triggerContext: {
      triggerSource: "worker",
      triggerHandler: "stepFollowConversation",
      triggerType: "flow_action",
    },
  })
}

export async function stepUnfollowConversation({
  conversation,
}: ExecuteStepProps<UnfollowConversationStepSchema>) {
  await conversationService.updateFollowed({
    workspaceId: conversation.workspaceId,
    id: conversation.id,
    contactId: conversation.contactId,
    followed: false,
    triggerContext: {
      triggerSource: "worker",
      triggerHandler: "stepUnfollowConversation",
      triggerType: "flow_action",
    },
  })
}

export async function stepDisableBot({
  conversation,
  startedByContactMessage,
  isBulkBroadcast,
  metadata,
}: ExecuteStepProps<DisableBotStepSchema>) {
  // Only a run positively known to react to the contact's message may reopen
  // the waiting-for-human window; broadcast, sequence, trigger-started and
  // delay-resumed runs (and any unknown origin) must not, or a pause days
  // later would fabricate a response time from the old message.
  const reactsToContactMessage =
    startedByContactMessage === true &&
    !isBulkBroadcast &&
    !isProactiveOutboundMetadata(metadata)
  await conversationService.disableBotState({
    workspaceId: conversation.workspaceId,
    botPauseReason: "flow",
    conversations: [conversation],
    reopenUnansweredHumanReplyWindow: reactsToContactMessage,
    triggerContext: {
      triggerSource: "worker",
      triggerHandler: "stepDisableBot",
      triggerType: "flow_action",
    },
  })
}

export async function stepEnableBot({
  conversation,
}: ExecuteStepProps<EnableBotStepSchema>) {
  await conversationService.enableBotState({
    workspaceId: conversation.workspaceId,
    conversations: [conversation],
    triggerContext: {
      triggerSource: "worker",
      triggerHandler: "stepEnableBot",
      triggerType: "flow_action",
    },
  })
}

/**
 * Shows typing, then holds the flow for the step's seconds: the wait is a delay
 * on the next continuation job, never a sleep. A first run counts the wait from
 * now; a retry counts from when the job was due, so it never waits longer than
 * configured (under a backlog it may wait less, or not at all). Showing typing
 * is best effort and never changes the wait.
 */
export const stepSendTyping = async (
  props: ExecuteStepProps<TypingStepSchema>,
): Promise<ExecuteStepResult> => {
  const { conversation, contactInbox: baseContactInbox } = props
  const seconds = Math.min(
    TYPING_STEP_MAX_SECONDS,
    Math.max(TYPING_STEP_MIN_SECONDS, props.step.seconds),
  )
  // A first run counts from now, however late the queue started it. A retry
  // counts from when the job was due, so it never waits longer than configured.
  const startedAt = props.isRetry
    ? (props.scheduledAt?.getTime() ?? Date.now())
    : Date.now()
  const deadline = startedAt + seconds * 1000

  // A retry must tell the channel only the time left, not the full `seconds`.
  const secondsLeft = Math.min(
    seconds,
    Math.ceil((deadline - Date.now()) / 1000),
  )

  try {
    const contactInbox = await resolveContactInbox(
      baseContactInbox,
      conversation.workspaceId,
      conversation.contactId,
    )
    if (contactInbox) {
      const jobKey = durableFlowIdentityHash(
        props.flowExecutionKey,
        props.nodeVisits,
        { stepId: props.step.id, contactInboxId: contactInbox.id },
      )
      // The first run's refreshes carry its own, later deadline.
      if (props.isRetry && !props.isBulkBroadcast && jobKey) {
        await cancelTypingRefreshes(jobKey)
      }
      if (secondsLeft > 0) {
        const data = {
          conversation,
          contactInbox,
          seconds: secondsLeft,
          metadata: props.metadata,
        }
        // Shared path so the WhatsApp wamid lookup lives in one place.
        const lifetime = await sendTypingToChannel({ ...data, typing: true })
        // A broadcast fans out to many contacts: one indicator, no refresh jobs.
        if (lifetime && !props.isBulkBroadcast) {
          await scheduleTypingRefreshes({
            runAts: planTypingRefreshes({
              lifetime,
              shownAt: Date.now(),
              deadline,
            }),
            now: Date.now(),
            deadline,
            data,
            jobKey,
          })
        }
      }
    }
  } catch (error) {
    logger.warn(
      { err: error, conversationId: conversation.id },
      "[flow] typing step could not show the indicator",
    )
  }

  return {
    status: "success",
    result: null,
    delayNextMs: Math.max(0, deadline - Date.now()),
  }
}
