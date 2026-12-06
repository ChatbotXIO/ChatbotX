import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { sendConversionEvent } from "@chatbotx.io/integration-meta-conversions"
import { resolveContactMessagingId } from "./channel-identity"
import { capiDatasetProvisioner } from "./dataset-provisioner"
import {
  type MetaConversionsErrorKey,
  MetaConversionsRequestError,
} from "./errors"
import {
  assertEventTimeAccepted,
  assertSendable,
  prepareManualEvent,
  type SendManualEventInput,
  type SignalContactInbox,
} from "./manual-event"
import { isProviderException } from "./offline-event"
import { metaConversionsService } from "./service"
import {
  CapiTestEventError,
  type CapiTestEventErrorReason,
} from "./test-event-error"

/**
 * What a refused test says, by the reason the sender gave. A customer whose
 * messaging id cannot address a test has no conversation that can carry one; a
 * reason not listed is a destination that cannot send.
 */
const testRefusalKey: Partial<
  Record<CapiTestEventErrorReason, MetaConversionsErrorKey>
> = {
  testEventCodeInvalid: "testEventCodeInvalid",
  invalidMessagingId: "contactNoConversation",
  contactNoConversation: "contactNoConversation",
  contactNotFound: "contactNotFound",
}

export type SendManualTestEventInput = Omit<
  SendManualEventInput,
  "contactInbox"
> & {
  /** The customer's chat on the destination; its `sourceId` addresses the test. */
  contactInbox: SignalContactInbox & Pick<ContactInboxModel, "sourceId">
  /** The code Events Manager shows under Test events, used for this call only. */
  testEventCode: string
}

/**
 * Sends the event to Meta with this request's test code (never stored), also
 * shown in Test Events: the same validation, destination and
 * customer as `sendManualEvent`, so the test is of the real event. Nothing is
 * stored, reserved or counted in ChatbotX; Meta may use it for ad measurement.
 * No `idempotencyKey` applies. A refusal is the declared error `sendManualEvent` would raise; Meta's own rejection is
 * `testEventFailed`.
 *
 * Only the event's name, value and currency are posted: the Test Events view
 * checks that the event arrives and is matched, not the order lines or the time.
 */
export async function sendManualTestEvent(
  rawInput: SendManualTestEventInput,
): Promise<void> {
  const { input, fields, loaded } = await prepareManualEvent(rawInput)
  assertEventTimeAccepted(input.occurredAt)
  const target = assertSendable(loaded, input.contactInbox)
  try {
    await metaConversionsService.sendTestEvent({
      channel: target.channel,
      integration: target.integration,
      testEventCode: rawInput.testEventCode,
      messagingId: resolveContactMessagingId(target.channel, {
        sourceId: rawInput.contactInbox.sourceId,
        ctwaClid: input.contactInbox.referral?.ctwaClid,
      }),
      provisionDataset: capiDatasetProvisioner(target.channel),
      send: sendConversionEvent,
      sample: {
        eventName: input.eventName,
        value: fields.value,
        currency: fields.currency,
      },
    })
  } catch (error) {
    if (error instanceof CapiTestEventError) {
      throw new MetaConversionsRequestError(
        testRefusalKey[error.reason] ?? "destinationNotConnected",
      )
    }
    if (isProviderException(error)) {
      throw new MetaConversionsRequestError("testEventFailed", error.message)
    }
    throw error
  }
}
