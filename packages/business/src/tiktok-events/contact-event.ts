import type { TiktokEventPayload } from "@chatbotx.io/database/partials"
import { tiktokEventsRepository } from "@chatbotx.io/database/repositories"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import {
  enqueueIntegrationJob,
  IntegrationJobAction,
} from "@chatbotx.io/worker-config"
import { contactService } from "../contact/service"
import { workspaceService } from "../workspace/service"
import { hashTiktokUser, tiktokSendJobId } from "./order-purchase"

/** The longest `value` TikTok is handed; a larger one is a mistake in the flow. */
const MAX_EVENT_VALUE = Number.MAX_SAFE_INTEGER
const DECIMAL_PATTERN = /^\d+(\.\d+)?$/
const CURRENCY_PATTERN = /^[A-Z]{3}$/

export type RecordTiktokContactEventInput = {
  workspaceId: string
  contactId: string
  /** A TikTok standard event name, e.g. `Purchase` or `Lead`. */
  eventName: string
  /** Resolved decimal string; sent together with `currency`. */
  value?: string
  currency?: string
  /** Shown to TikTok as `order_id` when set. */
  orderId?: string
  /**
   * What makes this event one event: the same key is reported once. A flow
   * step uses its step and the order id, or the run when there is none.
   */
  eventKey: string
}

export type TiktokContactEventOutcome =
  | { status: "queued"; eventRowId: string }
  | { status: "alreadySent"; eventRowId: string }
  | { status: "notConnected" }
  | { status: "noCustomerIdentity" }
  | { status: "invalidValue" }

/** TikTok's `event_id`: a short hash of the key, so any key fits and nothing personal shows. */
export const tiktokContactEventId = async (eventKey: string) =>
  `contact-event-${(await sha256Hex(eventKey)).slice(0, 40)}`

const parseMoney = (input: {
  value?: string
  currency?: string
}): { value: number; currency: string } | null | "invalid" => {
  const value = input.value?.trim()
  const currency = input.currency?.trim().toUpperCase()
  if (!(value || currency)) {
    return null
  }
  const amount = Number(value)
  if (
    !(value && currency && DECIMAL_PATTERN.test(value)) ||
    amount > MAX_EVENT_VALUE ||
    !CURRENCY_PATTERN.test(currency)
  ) {
    return "invalid"
  }
  return { value: amount, currency }
}

/**
 * Reports one event about a contact to the workspace's TikTok pixel: the
 * flow step "Send TikTok event". The contact is matched by the SHA-256 of
 * their phone and email, so a contact with neither is not sent.
 *
 * Records the event `pending` and queues its send, once per `eventKey`.
 * Throws only on a database failure; every refusal is an outcome.
 */
export async function recordTiktokContactEvent(
  input: RecordTiktokContactEventInput,
): Promise<TiktokContactEventOutcome> {
  const connection = await tiktokEventsRepository.findConnection(
    input.workspaceId,
  )
  if (!connection) {
    return { status: "notConnected" }
  }
  const money = parseMoney(input)
  if (money === "invalid") {
    return { status: "invalidValue" }
  }

  const eventId = await tiktokContactEventId(input.eventKey)
  const existing = await tiktokEventsRepository.findEventByEventId({
    workspaceId: input.workspaceId,
    eventId,
  })
  if (existing) {
    return { status: "alreadySent", eventRowId: existing.id }
  }

  const [contact, workspace] = await Promise.all([
    contactService.findById({
      workspaceId: input.workspaceId,
      id: input.contactId,
    }),
    workspaceService.findById({ id: input.workspaceId }),
  ])
  const user = await hashTiktokUser({
    phone: contact?.phoneNumber ?? null,
    email: contact?.email ?? null,
    contactId: contact?.id ?? null,
    targetCountry: workspace.targetCountry ?? null,
  })
  if (!(user.phone || user.email)) {
    return { status: "noCustomerIdentity" }
  }

  const orderId = input.orderId?.trim() || undefined
  const payload: TiktokEventPayload = {
    event: input.eventName,
    event_time: Math.floor(Date.now() / 1000),
    event_id: eventId,
    user,
    properties: {
      ...(money ?? {}),
      ...(orderId ? { order_id: orderId } : {}),
    },
  }
  const row = await tiktokEventsRepository.insertEvent({
    workspaceId: input.workspaceId,
    orderId: null,
    contactId: input.contactId,
    eventId,
    eventName: input.eventName,
    value: money?.value ?? null,
    currency: money?.currency ?? null,
    pixelCode: connection.pixelCode,
    payload,
  })
  if (!row) {
    // Recorded by a concurrent run of the same event: that run queued the send.
    const raced = await tiktokEventsRepository.findEventByEventId({
      workspaceId: input.workspaceId,
      eventId,
    })
    if (!raced) {
      throw new Error("TikTok event vanished after a conflicting insert")
    }
    return { status: "alreadySent", eventRowId: raced.id }
  }
  await enqueueIntegrationJob(
    {
      type: IntegrationJobAction.sendTiktokConversionEvent,
      data: { tiktokConversionEventId: row.id, workspaceId: row.workspaceId },
    },
    { jobId: tiktokSendJobId(row.id) },
  )
  return { status: "queued", eventRowId: row.id }
}
