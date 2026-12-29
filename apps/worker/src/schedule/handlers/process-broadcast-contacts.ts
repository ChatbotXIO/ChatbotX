import {
  type BroadcastForSend,
  type BroadcastRecipientForSend,
  broadcastService,
} from "@chatbotx.io/business"
import {
  broadcastSendsFlow,
  broadcastSendsTemplate,
  channelTypes,
  hasBroadcastSendForInbox,
  resolveBroadcastFlowSend,
  resolveBroadcastSendRatePerMinute,
  resolveBroadcastTemplateSend,
  usesBroadcastTargets,
} from "@chatbotx.io/database/partials"
import type {
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import {
  BROADCAST_PAYLOAD_TYPE,
  type MessengerTemplateParams,
  type WaTemplateParams,
} from "@chatbotx.io/flow-config"
import { mapWithConcurrency } from "@chatbotx.io/utils"
import {
  BROADCAST_SEND_PRIORITY,
  type BroadcastContactSendKind,
  broadcastContactSendJobId,
  ChatJobAction,
  chatQueue,
  IntegrationJobAction,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import { SMS_NOT_OPTED_IN_REASON } from "../../chat/handlers/sms-opt-in-gate"
import { isBlockedWorkspace } from "../../lib/is-blocked-workspace"
import { logger } from "../../lib/logger"
import {
  type PlannedSend,
  planBroadcastTick,
  releaseClaims,
} from "./broadcast-send-plan"

const BROADCAST_SEND_JOB_RETENTION_SECONDS = 3600
// Caps the fan-out of one hand-off batch's queue adds + markContactSentIfSending
// updates. The pg pool is `max: 10` connections; at up to 1000 recipients an
// unbounded Promise.all can queue far more concurrent connection requests
// than the pool has slots and a waiter can time out instead of getting a
// connection. See docs/plans/2026-09-20-broadcast-send-limit.md.
const BROADCAST_HANDOFF_CONCURRENCY = 100

/** The reasons a recipient cannot be enqueued; stored as the row's `errorContent`. */
const NO_TEMPLATE_FOR_PAGE_REASON =
  "no template selected for the contact's page"
const NO_FLOW_FOR_PAGE_REASON = "no flow selected for the contact's page"
const NO_SEND_FOR_PAGE_REASON =
  "no flow or template selected for the contact's page"

type ContactOnBroadcastForSend = BroadcastRecipientForSend

const downstreamJobOptions = (sendAt: number, jobId: string) => {
  // Measured at enqueue time, so time spent handing off earlier recipients
  // does not push this send later than its turn.
  const delay = Math.round(sendAt - Date.now())
  return {
    jobId,
    ...(delay > 0 ? { delay } : {}),
    priority: BROADCAST_SEND_PRIORITY,
    removeOnComplete: {
      age: BROADCAST_SEND_JOB_RETENTION_SECONDS,
      count: 100_000,
    },
  }
}

/** One reason a recipient cannot be handed to its send job, checked in order. */
type RecipientRule = {
  violated: (
    contactOnBroadcast: ContactOnBroadcastForSend,
    broadcast: BroadcastForSend,
  ) => boolean
  reason: string
}

const inboxIdOf = (contactOnBroadcast: ContactOnBroadcastForSend) =>
  contactOnBroadcast.contactInbox?.inboxId

// A multi-page broadcast delivers each page with its own flow or template; a
// page that ended up without one (a deleted flow, a contact outside every
// target) is a per-recipient failure, never a reason to stall the broadcast.
const recipientRules: readonly RecipientRule[] = [
  // SMS needs recorded consent: never hand a non-opted-in recipient to a send.
  {
    violated: (contact) =>
      contact.contactInbox?.channel === "sms" && !contact.contact?.smsOptIn,
    reason: SMS_NOT_OPTED_IN_REASON,
  },
  {
    violated: (contact, broadcast) =>
      broadcastSendsFlow(broadcast) && !contact.conversationId,
    reason: "missing conversation for flow send",
  },
  {
    violated: (contact, broadcast) => {
      const inboxId = inboxIdOf(contact)
      return (
        broadcastSendsFlow(broadcast) &&
        !(inboxId && resolveBroadcastFlowSend(broadcast, inboxId))
      )
    },
    reason: NO_FLOW_FOR_PAGE_REASON,
  },
  {
    violated: (contact, broadcast) =>
      broadcastSendsTemplate(broadcast) &&
      !(contact.conversation && contact.contactInbox),
    reason: "missing conversation/contactInbox for template send",
  },
  {
    violated: (contact, broadcast) => {
      const inboxId = inboxIdOf(contact)
      return (
        broadcastSendsTemplate(broadcast) &&
        !(inboxId && resolveBroadcastTemplateSend(broadcast, inboxId))
      )
    },
    reason: NO_TEMPLATE_FOR_PAGE_REASON,
  },
  // Last: nothing left to send for this page at all (every flow deleted,
  // no template) — the specific reasons above did not apply.
  {
    violated: (contact, broadcast) => {
      const inboxId = inboxIdOf(contact)
      return (
        usesBroadcastTargets(broadcast) &&
        !(inboxId && hasBroadcastSendForInbox(broadcast, inboxId))
      )
    },
    reason: NO_SEND_FOR_PAGE_REASON,
  },
]

const invalidBroadcastContact = (
  contactOnBroadcast: ContactOnBroadcastForSend,
  broadcast: BroadcastForSend,
): string | null =>
  recipientRules.find((rule) => rule.violated(contactOnBroadcast, broadcast))
    ?.reason ?? null

const markContactFailed = async (
  contactOnBroadcast: ContactOnBroadcastForSend,
  reason: string,
) => {
  await broadcastService.markContactFailed({
    broadcastId: contactOnBroadcast.broadcastId,
    contactId: contactOnBroadcast.contactId,
    reason,
  })
}

const enqueueBroadcastContact = async (
  broadcast: BroadcastForSend,
  contactOnBroadcast: ContactOnBroadcastForSend,
  { sendAt, claim, weight }: PlannedSend,
) => {
  const jobIdFor = (kind: BroadcastContactSendKind) =>
    broadcastContactSendJobId(
      broadcast.id,
      contactOnBroadcast.contactId,
      kind,
      broadcast.resumeCount,
    )
  // Where a job's in-flight place is held, and what its pacing gate weighs,
  // for whoever releases or admits it: only the job the claim was made for
  // carries it.
  const claimMetadataFor = (kind: BroadcastContactSendKind) =>
    claim?.jobId === jobIdFor(kind)
      ? { inboxId: claim.inboxId, channel: claim.channel, weight }
      : {}
  const contactInbox = contactOnBroadcast.contactInbox as ContactInboxModel
  const flowId = broadcastSendsFlow(broadcast)
    ? resolveBroadcastFlowSend(broadcast, contactInbox.inboxId)
    : null
  if (flowId) {
    await integrationQueue.add(
      IntegrationJobAction.sendFlow,
      {
        type: IntegrationJobAction.sendFlow,
        data: {
          flowId,
          conversationId: contactOnBroadcast.conversationId,
          contactInboxId: contactOnBroadcast.contactInboxId,
          // The flow stop/resume guard's ONE authoritative "initial
          // broadcast dispatch" marker (see the field's doc comment in
          // worker-config). Every re-dispatch downstream of this one must
          // leave it unset.
          initialBroadcastDispatch: true,
          metadata: {
            type: BROADCAST_PAYLOAD_TYPE,
            broadcastId: broadcast.id,
            contactInboxId: contactOnBroadcast.contactInboxId,
            ...claimMetadataFor("flow"),
          },
        },
      },
      downstreamJobOptions(sendAt, jobIdFor("flow")),
    )
  }

  const templateSend = broadcastSendsTemplate(broadcast)
    ? resolveBroadcastTemplateSend(broadcast, contactInbox.inboxId)
    : null
  if (!templateSend) {
    return
  }

  if (broadcast.channel === channelTypes.enum.messenger) {
    // create-broadcast.action stores { ...templateParams, buttons: [...] } in templateData.
    // Separate buttons so the job type receives the correct shape.
    type RawMessengerData = MessengerTemplateParams & {
      buttons?: Array<{ id: string; label: string; flowId?: string }>
    }
    const rawMessengerData = templateSend.templateData as
      | RawMessengerData
      | undefined
    const { buttons: broadcastButtons, ...cleanMessengerParams } =
      rawMessengerData ?? ({} as RawMessengerData)

    await chatQueue.add(
      ChatJobAction.sendMessengerTemplateMessage,
      {
        type: ChatJobAction.sendMessengerTemplateMessage,
        data: {
          conversation: contactOnBroadcast.conversation as ConversationModel,
          contactInbox,
          templateId: templateSend.templateId,
          broadcastId: broadcast.id,
          templateData:
            Object.keys(cleanMessengerParams).length > 0
              ? (cleanMessengerParams as MessengerTemplateParams)
              : undefined,
          buttons: broadcastButtons,
          metadata: {
            type: BROADCAST_PAYLOAD_TYPE,
            broadcastId: broadcast.id,
            contactInboxId: contactOnBroadcast.contactInboxId,
            ...claimMetadataFor("template"),
          },
        },
      },
      downstreamJobOptions(sendAt, jobIdFor("template")),
    )
    return
  }

  await chatQueue.add(
    ChatJobAction.sendWhatsappTemplateMessage,
    {
      type: ChatJobAction.sendWhatsappTemplateMessage,
      data: {
        conversation: contactOnBroadcast.conversation as ConversationModel,
        contactInbox,
        templateId: templateSend.templateId,
        broadcastId: broadcast.id,
        templateData: templateSend.templateData as WaTemplateParams | undefined,
        metadata: {
          type: BROADCAST_PAYLOAD_TYPE,
          broadcastId: broadcast.id,
          contactInboxId: contactOnBroadcast.contactInboxId,
          ...claimMetadataFor("template"),
        },
      },
    },
    downstreamJobOptions(sendAt, jobIdFor("template")),
  )
}

export const processBroadcastContacts = async (broadcastId: string) => {
  const broadcasts = await broadcastService.listSendableById({ broadcastId })

  if (broadcasts.length === 0) {
    return { processed: 0 }
  }

  if (await isBlockedWorkspace(broadcasts[0].workspaceId)) {
    return { processed: 0 }
  }

  let totalProcessed = 0

  for (const broadcast of broadcasts) {
    // Claims a lease that keeps two successful hand-off batches of the same
    // broadcast at least 55s apart (see docs/plans/2026-09-20-broadcast-send-limit.md).
    // The claim runs BEFORE the fetch on purpose: a refused tick must cost
    // one Redis command and nothing else, since most ticks for a
    // fast-cadenced broadcast will be refused. A refused claim hands off
    // nothing this tick; the next reconcileBroadcasts tick (≤ 60s later)
    // retries because handoffCompletedAt is still null.
    const claimed = await broadcastService.claimDispatchWindow({
      broadcastId: broadcast.id,
    })

    if (!claimed) {
      logger.debug(
        { broadcastId: broadcast.id },
        "processBroadcastContacts: dispatch window lease still held, skipping this tick",
      )
      continue
    }

    const batchSize = resolveBroadcastSendRatePerMinute(broadcast)

    const { sends, hasMore, pacingUnavailable } = await planBroadcastTick({
      broadcast,
      batchSize,
      isSendable: (recipient) => !invalidBroadcastContact(recipient, broadcast),
    })

    if (pacingUnavailable) {
      continue
    }

    if (sends.length === 0 && !hasMore) {
      // Everything has been handed to the channel; finalizeBroadcasts resolves sent|failed.
      await broadcastService.markHandoffCompleted({ broadcastId: broadcast.id })
      continue
    }

    let retryableFailure: unknown = null
    // Sends whose job was added: their claim stays, whatever happens after.
    const enqueued = new Set<PlannedSend>()

    const handOffRecipient = async (planned: PlannedSend): Promise<boolean> => {
      const contactOnBroadcast = planned.recipient
      const invalidReason = invalidBroadcastContact(
        contactOnBroadcast,
        broadcast,
      )

      if (invalidReason) {
        await markContactFailed(contactOnBroadcast, invalidReason)
        return false
      }

      await enqueueBroadcastContact(broadcast, contactOnBroadcast, planned)
      enqueued.add(planned)
      // Conditioned on the broadcast still being `sending` (I1 lost-update
      // fix): a stale in-flight job from a stopped/resumed run cannot
      // resurrect a row that resume/cleanup has since reset or purged.
      await broadcastService.markContactSentIfSending({
        broadcastId: broadcast.id,
        contactId: contactOnBroadcast.contactId,
      })

      return true
    }

    const settledResults = await mapWithConcurrency(
      sends,
      BROADCAST_HANDOFF_CONCURRENCY,
      handOffRecipient,
    )

    for (const [index, result] of settledResults.entries()) {
      if (result.status === "rejected") {
        retryableFailure ??= result.reason
        const failedRecipient = sends[index]?.recipient
        logger.error(
          {
            err: result.reason,
            broadcastId: broadcast.id,
            contactId: failedRecipient?.contactId,
            contactInboxId: failedRecipient?.contactInboxId,
          },
          "Retryable error sending broadcast contact",
        )
        continue
      }

      if (result.value) {
        totalProcessed++
      }
    }

    // A job that was never added holds no place: give it back, it stays pending.
    await releaseClaims(
      sends.filter(
        (send, index) =>
          settledResults[index]?.status === "rejected" && !enqueued.has(send),
      ),
    )

    if (retryableFailure) {
      throw retryableFailure
    }

    // More rows remain; reconcileBroadcasts cron drives the next batch.
    // Keep a single driver so kick + cron share one jobId and cannot multiply.
    if (hasMore) {
      continue
    }

    await broadcastService.markHandoffCompleted({ broadcastId: broadcast.id })
  }

  return { processed: totalProcessed }
}
