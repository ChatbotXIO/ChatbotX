import { contactInboxRepository } from "@chatbotx.io/database/repositories"
import { capiTestMessagingIdSchema } from "@chatbotx.io/utils/meta-capi"
import { findAccessibleContactId } from "./accessible-contact"
import { resolveContactMessagingId } from "./channel-identity"
import {
  capiEventRequiresCtwaClid,
  isMessagingIdUsable,
} from "./channel-policy"
import type { MetaConversionsChannel, SendTestEventInput } from "./schema"
import { CapiTestEventError } from "./test-event-error"

type TestCustomer = {
  /** The id the sample event is addressed to; never returned to a caller. */
  messagingId: string
  /** The contact it belongs to; null for an explicit messaging id. */
  contactId: string | null
}

/** Resolves who the sample test event is about (see `sendTestEvent`). */
export async function resolveTestCustomer<
  TChannel extends MetaConversionsChannel,
>(input: SendTestEventInput<TChannel>): Promise<TestCustomer> {
  if (input.messagingId !== undefined) {
    const parsed = capiTestMessagingIdSchema.safeParse(input.messagingId)
    if (!parsed.success) {
      throw new CapiTestEventError("invalidMessagingId", {
        cause: parsed.error,
      })
    }
    if (!isMessagingIdUsable(input.channel, parsed.data)) {
      throw new CapiTestEventError("invalidMessagingId")
    }
    return { messagingId: parsed.data, contactId: null }
  }

  const { integration, channel } = input
  if (!input.contact) {
    throw new CapiTestEventError("sampleCustomerRequired")
  }
  const contactId = await findAccessibleContactId({
    workspaceId: integration.workspaceId,
    identifier: input.contact,
    assertContactAccess: input.assertContactAccess,
    canMatchByEmailOrPhone: input.canMatchByEmailOrPhone,
  })
  if (!contactId) {
    throw new CapiTestEventError("contactNotFound")
  }
  const chat = await contactInboxRepository.findNewestForDestination({
    workspaceId: integration.workspaceId,
    inboxId: integration.inboxId,
    contactId,
    requireCtwaClid: capiEventRequiresCtwaClid(channel, "business_messaging"),
  })
  if (!chat) {
    throw new CapiTestEventError("contactNoConversation")
  }
  const messagingId = resolveContactMessagingId(channel, {
    sourceId: chat.sourceId,
    ctwaClid: chat.referral?.ctwaClid,
  })
  // A chat that was not made by this channel's own conversation (e.g. a contact
  // from an Inbound Webhook) has no id Meta accepts: refuse before any request.
  if (!isMessagingIdUsable(channel, messagingId)) {
    throw new CapiTestEventError("contactNoConversation")
  }
  return { messagingId, contactId: chat.contactId }
}
