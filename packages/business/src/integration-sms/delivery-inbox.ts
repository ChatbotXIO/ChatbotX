import { db } from "@chatbotx.io/database/client"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { normalizePhoneToE164 } from "../contact/phone"
import { contactInboxService } from "../contact-inbox/service"
import { integrationSmsService } from "./service"

const SMS_CHANNEL = "sms"

/**
 * Where an SMS-targeted flow node sends when the run is on another channel
 * (a Messenger flow texting the contact):
 *
 * - `contactInbox`: the contact's own SMS contact inbox (the one it last
 *   texted from first) on a connected number. A normal SMS send: replies come
 *   back to this contact.
 * - `direct`: the contact has no SMS contact inbox on a connected number, so
 *   the text goes straight
 *   to its phone number from the workspace's first connected SMS number. No
 *   contact inbox is created and no other contact's identity is used, even
 *   when another contact owns that number: the contacts stay separate.
 */
export type SmsDeliveryTarget =
  | { kind: "contactInbox"; contactInbox: ContactInboxModel }
  | { kind: "direct"; inboxId: string; to: string }

/**
 * The SMS delivery target of a contact, or `undefined` when there is none (no
 * usable phone, or no connected SMS number). Consent is not checked here: the
 * send path's SMS opt-in gate reads the flow contact's own `smsOptIn`.
 */
export const resolveSmsDeliveryTarget = async (props: {
  workspaceId: string
  contactId: string
}): Promise<SmsDeliveryTarget | undefined> => {
  const { workspaceId, contactId } = props

  // An SMS inbox can send only while it is connected and still has its
  // number row (a disconnect deletes the row and marks the inbox
  // disconnected, but keeps the contact inboxes on it).
  const [contactInboxes, numbers, connectedInboxes] = await Promise.all([
    contactInboxService.listByContactIdUncached({ workspaceId, contactId }),
    integrationSmsService.listByWorkspace({ workspaceId }),
    db.query.inboxModel.findMany({
      where: { workspaceId, channel: SMS_CHANNEL, status: "connected" },
      columns: { id: true },
    }),
  ])
  const connected = new Set(connectedInboxes.map((inbox) => inbox.id))
  const sendable = numbers.filter((row) => connected.has(row.inboxId))
  const sendableInboxIds = new Set(sendable.map((row) => row.inboxId))

  // A contact inbox on a disconnected number is skipped: the text then goes
  // from another connected number, directly to the phone.
  const own = contactInboxes
    .filter(
      (row) => row.channel === SMS_CHANNEL && sendableInboxIds.has(row.inboxId),
    )
    .sort(
      (a, b) =>
        new Date(b.lastIncomingMessageAt ?? 0).getTime() -
        new Date(a.lastIncomingMessageAt ?? 0).getTime(),
    )[0]
  if (own) {
    const contactInbox = await contactInboxService.findByUncached({
      where: { id: own.id, contactId },
    })
    if (contactInbox) {
      return { kind: "contactInbox", contactInbox }
    }
  }

  const number = sendable[0]
  if (!number) {
    return
  }

  const [contact, workspace] = await Promise.all([
    db.query.contactModel.findFirst({
      where: { id: contactId, workspaceId },
      columns: { phoneNumber: true },
    }),
    db.query.workspaceModel.findFirst({
      where: { id: workspaceId },
      columns: { targetCountry: true },
    }),
  ])
  const rawPhone = contact?.phoneNumber?.trim()
  if (!rawPhone) {
    return
  }
  const to = normalizePhoneToE164(rawPhone, workspace?.targetCountry)
  if (!to) {
    return
  }

  return { kind: "direct", inboxId: number.inboxId, to }
}
