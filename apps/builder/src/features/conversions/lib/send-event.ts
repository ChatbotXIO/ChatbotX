import {
  isValidCapiEmail,
  isValidCapiPhone,
} from "@chatbotx.io/business/meta-conversions/identifier-validity"
import type { ConversionMatchedAs } from "@chatbotx.io/database/partials"
import { metaCapiActionSourcePolicy } from "@chatbotx.io/utils/meta-capi"
import type { z } from "zod"
import type { sendConversionEventsRequest } from "../schema/event"
import type { FailureCode } from "./event-display"
import { REPORTABLE_EVENTS, type ReportableEvent } from "./event-filters"
import type { SendRefusal } from "./send-refusal"

export type CustomerKind = "chat" | "inStore"

/** "Other" in the event picker: a free-named event, in-store sales only. */
export const OTHER_EVENT = "custom"
export type PickedEvent = ReportableEvent | typeof OTHER_EVENT

/**
 * The events each kind of customer can be reported with. A chatted customer
 * takes the business-messaging catalog (purchase, lead and the order
 * statuses); an in-store sale takes Meta's standard events, of which Purchase
 * and Lead are the ones sellers use, plus a free name.
 */
export const eventsForCustomer = {
  chat: REPORTABLE_EVENTS,
  inStore: ["purchase", "lead", OTHER_EVENT],
} as const satisfies Record<CustomerKind, readonly PickedEvent[]>

/** What the seller filled in, across the three steps. */
export type SendEventDraft = {
  kind: CustomerKind
  contact: { id: string; name: string } | null
  destinationKey: string | null
  phone: string
  email: string
  event: PickedEvent
  customName: string
  /** A store order that fills the value; null when the value is typed. */
  orderNumber: number | null
  value: string
  currency: string
  /** A `datetime-local` value; empty means now (or when the order reached that status). */
  occurredAt: string
}

export const emptyDraft = (
  lockedDestinationKey: string | null,
): SendEventDraft => ({
  kind: "chat",
  contact: null,
  destinationKey: lockedDestinationKey,
  phone: "",
  email: "",
  event: "purchase",
  customName: "",
  orderNumber: null,
  value: "",
  currency: "",
  occurredAt: "",
})

/**
 * Picking, changing or clearing the chatted customer. What hangs on the
 * previous customer (their order, the values and time taken from it, what was
 * typed for them) is cleared, so one customer's order is never sent for another.
 */
export const customerChangePatch = (
  contact: SendEventDraft["contact"],
): Partial<SendEventDraft> => ({
  contact,
  orderNumber: null,
  value: "",
  currency: "",
  occurredAt: "",
  phone: "",
  email: "",
})

const nonEmpty = (text: string): string | undefined => text.trim() || undefined

const needsValue = (event: PickedEvent): boolean =>
  event !== "lead" && event !== OTHER_EVENT

export type IdentifierIssues = { phone: boolean; email: boolean }

/**
 * Which typed identifier the server would refuse (`phoneInvalid`, `emailInvalid`),
 * judged by the server's own rule; an empty field is never an issue.
 */
export function identifierIssues(
  draft: Pick<SendEventDraft, "phone" | "email">,
  targetCountry: string | null,
): IdentifierIssues {
  const phone = nonEmpty(draft.phone)
  const email = nonEmpty(draft.email)
  return {
    phone: phone !== undefined && !isValidCapiPhone(phone, targetCountry),
    email: email !== undefined && !isValidCapiEmail(email),
  }
}

/** Whether step 1 is filled in enough to go on (the destination's own readiness is checked on its own). */
export function isCustomerStepComplete(
  draft: SendEventDraft,
  targetCountry: string | null,
): boolean {
  if (draft.kind === "chat") {
    return draft.contact !== null
  }
  const issues = identifierIssues(draft, targetCountry)
  return (
    draft.destinationKey !== null &&
    !issues.phone &&
    !issues.email &&
    (nonEmpty(draft.phone) !== undefined || nonEmpty(draft.email) !== undefined)
  )
}

/** Why the "when it happened" time cannot be used; null for a time inside the window (or none: it is then now). */
export type WhenIssue = "invalid" | "future" | "tooOld"

export function whenIssue(draft: SendEventDraft, now: Date): WhenIssue | null {
  if (!draft.occurredAt) {
    return null
  }
  const at = new Date(draft.occurredAt)
  if (Number.isNaN(at.getTime())) {
    return "invalid"
  }
  if (at > now) {
    return "future"
  }
  return at < oldestSendableAt(draft.kind, now) ? "tooOld" : null
}

/** A positive number the seller typed, or null for anything else (an empty box, text, zero). */
const positiveNumber = (text: string): number | null => {
  const value = Number(text)
  return text.trim() !== "" && Number.isFinite(value) && value > 0
    ? value
    : null
}

/** Whether step 2 is filled in enough to review. */
export function isEventStepComplete(
  draft: SendEventDraft,
  now: Date,
  targetCountry: string | null,
): boolean {
  if (whenIssue(draft, now) !== null) {
    return false
  }
  const issues = identifierIssues(draft, targetCountry)
  if (issues.phone || issues.email) {
    return false
  }
  if (draft.event === OTHER_EVENT && !nonEmpty(draft.customName)) {
    return false
  }
  if (draft.event === "lead" && draft.kind === "chat") {
    return (
      nonEmpty(draft.phone) !== undefined || nonEmpty(draft.email) !== undefined
    )
  }
  if (!needsValue(draft.event) || draft.orderNumber !== null) {
    return true
  }
  // A typed value is money: it needs the currency it is in.
  return positiveNumber(draft.value) !== null && draft.currency !== ""
}

/** A phone as the review shows it: only its last digits. */
export const maskPhone = (phone: string): string => {
  const trimmed = phone.trim()
  return `${"•".repeat(Math.max(trimmed.length - 4, 0))}${trimmed.slice(-4)}`
}

/** An email as the review shows it: its first letter and its domain. */
export const maskEmail = (email: string): string => {
  const [local = "", domain] = email.trim().split("@")
  return domain === undefined ? "•••" : `${local.slice(0, 1)}•••@${domain}`
}

const occurredAtOf = (draft: SendEventDraft): Date | undefined =>
  draft.occurredAt ? new Date(draft.occurredAt) : undefined

type OfflineEvent = z.input<
  typeof sendConversionEventsRequest
>["events"][number]

/** The in-store event the draft describes, in the shape the send route takes. */
export function toOfflineEvent(
  draft: SendEventDraft,
  eventId: string,
): OfflineEvent {
  const hasOrder = draft.orderNumber !== null
  return {
    event: draft.event,
    customName:
      draft.event === OTHER_EVENT ? nonEmpty(draft.customName) : undefined,
    customer: { phone: nonEmpty(draft.phone), email: nonEmpty(draft.email) },
    orderNumber: draft.orderNumber ?? undefined,
    value: hasOrder ? undefined : nonEmpty(draft.value),
    currency: hasOrder ? undefined : nonEmpty(draft.currency),
    eventId,
    occurredAt: occurredAtOf(draft),
  }
}

/** The chat event the draft describes (`dryRun` and the key are the caller's). */
export function toChatEvent(draft: SendEventDraft) {
  if (draft.event === OTHER_EVENT) {
    throw new Error("A chatted customer is reported with a catalog event")
  }
  const hasOrder = draft.orderNumber !== null
  return {
    event: draft.event,
    orderNumber: draft.orderNumber ?? undefined,
    value: hasOrder ? undefined : nonEmpty(draft.value),
    currency: hasOrder ? undefined : nonEmpty(draft.currency),
    email: nonEmpty(draft.email),
    phone: nonEmpty(draft.phone),
    occurredAt: occurredAtOf(draft),
  }
}

/**
 * What the server would receive for the draft, with nothing that is only the dialog's
 * own state (the customer's name, the step). Two drafts with the same content are
 * one event, so they share a submission key (`useSubmissionKey`).
 */
export function submissionContentOf(
  draft: SendEventDraft,
  destinationKey: string | null,
) {
  return {
    contactId: draft.contact?.id ?? null,
    destinationKey,
    event:
      draft.kind === "chat" && draft.event !== OTHER_EVENT
        ? toChatEvent(draft)
        : toOfflineEvent(draft, ""),
  }
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * How many days back Meta still accepts an event: the shared action-source
 * policy (7 days for a chatted customer, 62 for an in-store sale), never a
 * number of this file's own.
 */
export const sendWindowDays = {
  chat: metaCapiActionSourcePolicy.business_messaging.maxEventAgeDays,
  inStore: metaCapiActionSourcePolicy.physical_store.maxEventAgeDays,
} as const satisfies Record<ConversionMatchedAs, number>

/** The oldest time an event of this kind may still be sent with. */
export const oldestSendableAt = (
  matchedAs: ConversionMatchedAs,
  now: Date,
): Date => new Date(now.getTime() - sendWindowDays[matchedAs] * MS_PER_DAY)

/** How a send ended, in the words the review step shows. */
export type SendOutcome =
  | { kind: "sent" }
  | { kind: "testSent" }
  /** Stored and waiting for the worker (an in-store event is sent in the background). */
  | { kind: "queued"; eventId: string | null }
  | { kind: "replayed" }
  | { kind: "alreadySent" }
  | { kind: "didNotGoOut"; reason: FailureCode | null }
  | { kind: "refused"; refusal: SendRefusal }

/** A send that settled the event for good: it must not be sent again from this dialog. */
export const isTerminalOutcome = (outcome: SendOutcome | null): boolean =>
  outcome !== null && outcome.kind !== "testSent" && outcome.kind !== "refused"
