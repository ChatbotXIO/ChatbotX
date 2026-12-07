import type {
  AdsConversionEventSource,
  AdsConversionRuleFrequency,
} from "@chatbotx.io/database/schema"
import { formatUtcDay } from "../lib/date"

/**
 * The deterministic `sourceEventId` of every Auto send rule event. The database
 * unique key on it dedupes repeated sends and job retries, so a key must stay
 * byte-identical to what already-stored rows carry. Every producer builds its key
 * here and `ruleIdOfSourceEventId` reads the rule back from it, so the two cannot
 * drift. The rule id always follows `rule-` or `rule:`.
 */

/** A rule that fired for an ad-attributed chat, once per UTC day (`day` is `YYYY-MM-DD`). */
export const inboxRuleSourceEventId = (input: {
  ruleId: string
  attributionId: string
  day: string
}): string => `rule-${input.ruleId}-inbox-${input.attributionId}-${input.day}`

/**
 * A tag, keyword, reply or template rule for an ad-attributed chat. `oncePerDay`
 * keeps the original key (one per chat per UTC day of the occurrence, taken from
 * the occurrence's own time and never from the worker's clock, so a redelivered
 * occurrence lands on the same key after midnight); `everyOccurrence` keys on the
 * occurrence's own persisted id (the message id, or the id minted with the tag
 * link), so a replay of one occurrence collides with itself and two occurrences
 * never do.
 */
export const occurrenceRuleSourceEventId = (input: {
  ruleId: string
  attributionId: string
  frequency: AdsConversionRuleFrequency
  occurredAt: Date
  occurrenceId: string
}): string =>
  input.frequency === "everyOccurrence"
    ? `rule-${input.ruleId}-inbox-${input.attributionId}-occ-${input.occurrenceId}`
    : inboxRuleSourceEventId({
        ruleId: input.ruleId,
        attributionId: input.attributionId,
        day: formatUtcDay(input.occurredAt),
      })

/** An order-status rule, once per order, occurrence and event. */
export const orderRuleSourceEventId = (input: {
  ruleId: string
  orderId: string
  occurrence: string
  eventType: string
}): string =>
  `rule:${input.ruleId}:order:${input.orderId}:occurrence:${input.occurrence}:event:${input.eventType}`

/** A contact-info rule, once per contact inbox and kind of info. */
export const contactInfoRuleSourceEventId = (input: {
  ruleId: string
  infoType: string
  contactInboxId: string
}): string =>
  `rule:${input.ruleId}:contactInfo:${input.infoType}:${input.contactInboxId}`

const RULE_SOURCE_EVENT_ID = /^rule[:-](\d+)[:-]/

/**
 * The Auto send rule that produced an event. Only `rule` rows have one (a trigger
 * or platform event is no rule's).
 */
export const ruleIdOfSourceEventId = (
  source: AdsConversionEventSource,
  sourceEventId: string,
): string | null =>
  source === "rule"
    ? (RULE_SOURCE_EVENT_ID.exec(sourceEventId)?.[1] ?? null)
    : null
