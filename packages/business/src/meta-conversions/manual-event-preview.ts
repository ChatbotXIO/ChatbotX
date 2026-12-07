import {
  conversionOrderOccurrenceRepository,
  metaCapiDestinationRepository,
  orderOccurrenceKeyOf,
} from "@chatbotx.io/database/repositories"
import { metaCapiChannelSchema } from "@chatbotx.io/utils/meta-capi"
import { contactService } from "../contact/service"
import {
  type AlreadySent,
  alreadySentOf,
  metaOrderOccurrence,
} from "../conversions/order-occurrence"
import { resolveIntegrationCapiConnection } from "./connection-state"
import { chatDefaultCurrency } from "./default-currency"
import {
  type ConversationSignalState,
  customerSendBlocker,
  eventTimeError,
  isLoginSupported,
  loadInbox,
  prepareManualEvent,
  type SendManualEventInput,
  type SignalContactInbox,
  type SignalWorkspace,
} from "./manual-event"
import type { SignalTarget } from "./manual-event-projection"
import {
  type MetaCapiSupportState,
  type ReadinessResult,
  readinessStrategies,
} from "./readiness"
import { resolveIntegrationForChannel } from "./service"

// The reads that go before a send: the dry run and the state the signal popover opens with.

const signalSupport = (target: SignalTarget | null): MetaCapiSupportState => {
  if (!target) {
    return "unsupportedChannel"
  }
  return isLoginSupported(target.channel, target.integration)
    ? "supported"
    : "unsupportedLogin"
}

/**
 * "Check before sending" (`dryRun`) for a signal about a contact's conversation:
 * validates the same input a send would and reads the same connection state,
 * then reports whether the send would go out. Nothing is stored, reserved or
 * sent. An invalid value, currency or identifier throws exactly as the send does.
 */
export async function previewManualEvent(
  rawInput: SendManualEventInput,
): Promise<ReadinessResult> {
  const { input, loaded: target } = await prepareManualEvent(rawInput)
  const orderAlreadySent = target
    ? await findHeldOrderOccurrence(input, target)
    : undefined
  return readinessStrategies.conversation({
    state: {
      support: signalSupport(target),
      connection: target
        ? resolveIntegrationCapiConnection(target.channel, target.integration)
        : "notConnected",
    },
    hasRequiredClickId:
      !target ||
      customerSendBlocker(target.channel, input.contactInbox) === null,
    orderAlreadySent,
    eventTimeError: eventTimeError(input.occurredAt) ?? undefined,
  })
}

/** What a send would answer `alreadySent` for: the holder of this order's event at the target's destination, read without locking or storing. */
async function findHeldOrderOccurrence(
  input: SendManualEventInput & { eventName: string },
  target: SignalTarget,
): Promise<AlreadySent | undefined> {
  if (!input.storeOrderId) {
    return
  }
  const destination = await metaCapiDestinationRepository.readState({
    channel: target.channel,
    workspaceId: input.workspace.id,
    integrationId: target.integration.id,
  })
  const occurrence =
    destination &&
    metaOrderOccurrence({
      dedup: destination.orderEventDedup,
      metaResourceId: destination.metaResourceId,
      source: "manual",
      eventName: input.eventName,
      storeOrderId: input.storeOrderId,
    })
  if (!occurrence) {
    return
  }
  const key = {
    channel: target.channel,
    metaResourceId: occurrence.metaResourceId,
    orderId: input.storeOrderId,
    eventType: occurrence.eventType,
  }
  const holder = (
    await conversionOrderOccurrenceRepository.findBlockingHolders({
      workspaceId: input.workspace.id,
      keys: [key],
    })
  ).get(orderOccurrenceKeyOf(key))

  return holder ? alreadySentOf(holder) : undefined
}

/**
 * What the signal popover needs to open: support, connection and test mode,
 * from one integration read and no Meta call.
 */
export async function getConversationSignalState(input: {
  workspace: SignalWorkspace
  contactInbox: SignalContactInbox
  /** Whether the caller may see the contact's email and phone; false skips the contact read. */
  includeCustomerIdentifier: boolean
}): Promise<ConversationSignalState> {
  const { workspace, contactInbox, includeCustomerIdentifier } = input
  const inbox = await loadInbox(workspace, contactInbox)
  const base = {
    defaultCurrency: chatDefaultCurrency(workspace.targetCountry),
    inbox: { id: inbox.id, channel: inbox.channel },
  }
  const channel = metaCapiChannelSchema.safeParse(inbox.channel)
  if (!channel.success) {
    return {
      ...base,
      support: "unsupportedChannel",
      connection: "notConnected",
      testMode: false,
      integrationId: null,
      customerIdentifier: null,
    }
  }
  const integration = await resolveIntegrationForChannel(channel.data, {
    inboxId: inbox.id,
    workspaceId: workspace.id,
  })
  const contact = includeCustomerIdentifier
    ? await contactService.findById({
        workspaceId: workspace.id,
        id: contactInbox.contactId,
      })
    : null
  return {
    ...base,
    customerIdentifier: contact?.phoneNumber || contact?.email || null,
    support: isLoginSupported(channel.data, integration)
      ? "supported"
      : "unsupportedLogin",
    connection: resolveIntegrationCapiConnection(channel.data, integration),
    testMode: Boolean(integration.capiTestEventCode),
    integrationId: integration.id,
  }
}
