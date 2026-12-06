import {
  type MetaCapiActionSource,
  metaCapiActionSourcePolicy,
} from "@chatbotx.io/utils/meta-capi"
import {
  type MetaConversionsErrorBody,
  metaConversionsErrorBody,
} from "./errors"
import type { ResolvedCustomer } from "./offline-customer"
import { maxEventAgeMs } from "./timing"

/** `occurredAt` may run this far ahead of the server clock (clock skew between systems). */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000

export function validateEventAge(
  occurredAt: Date,
  actionSource: MetaCapiActionSource,
  now: Date,
): MetaConversionsErrorBody | null {
  if (occurredAt.getTime() - now.getTime() > FUTURE_TOLERANCE_MS) {
    return metaConversionsErrorBody("eventInFuture")
  }
  const days = metaCapiActionSourcePolicy[actionSource].maxEventAgeDays
  return now.getTime() - occurredAt.getTime() > maxEventAgeMs(actionSource)
    ? metaConversionsErrorBody(
        "eventTooOld",
        `Meta accepts events up to ${days} days old for this kind of customer.`,
      )
    : null
}

/** The event name a customer kind sends, or why it cannot: the one thing the two callers differ on. */
export type NameResolver = (
  actionSource: MetaCapiActionSource,
) =>
  | { ok: true; eventName: string }
  | { ok: false; error: MetaConversionsErrorBody }

export type ResolvedEventKind =
  | {
      ok: true
      customer: ResolvedCustomer
      actionSource: MetaCapiActionSource
      eventName: string
    }
  | {
      ok: false
      /** `expired`: the event is older than Meta accepts for this kind; any other refusal is `invalid`. */
      reason: "expired" | "invalid"
      error: MetaConversionsErrorBody
    }

const actionSourceOf = (customer: ResolvedCustomer): MetaCapiActionSource =>
  customer.matchedAs === "chat" ? "business_messaging" : "physical_store"

const attempt = (
  customer: ResolvedCustomer,
  input: { resolveName: NameResolver; occurredAt: Date; now: Date },
): ResolvedEventKind => {
  const actionSource = actionSourceOf(customer)
  const name = input.resolveName(actionSource)
  if (!name.ok) {
    return { ok: false, reason: "invalid", error: name.error }
  }
  const ageError = validateEventAge(input.occurredAt, actionSource, input.now)
  if (ageError) {
    return {
      ok: false,
      reason:
        ageError.code === metaConversionsErrorBody("eventTooOld").code
          ? "expired"
          : "invalid",
      error: ageError,
    }
  }
  return { ok: true, customer, actionSource, eventName: name.eventName }
}

/**
 * Which kind of event a customer's event goes out as. A chat customer sends it
 * as a chat event, unless it cannot (older than the chat window, or a name only
 * an in-store sale allows); then, when the customer also has an email or phone,
 * it falls back to an in-store sale automatically. With no email or phone the
 * chat refusal stands. The offline route and the file import share this rule.
 */
export function resolveEventKind(input: {
  customer: ResolvedCustomer
  resolveName: NameResolver
  occurredAt: Date
  now: Date
}): ResolvedEventKind {
  const asIs = attempt(input.customer, input)
  if (asIs.ok || input.customer.matchedAs !== "chat") {
    return asIs
  }
  const { inStoreUserData } = input.customer
  if (!inStoreUserData) {
    return asIs
  }
  const fallback = attempt(
    {
      matchedAs: "inStore",
      contactId: input.customer.contactId,
      userData: inStoreUserData,
    },
    input,
  )
  return fallback.ok ? fallback : asIs
}
