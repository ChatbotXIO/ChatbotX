import type { AdsConversionRuleSuggestionGroup } from "@chatbotx.io/database/repositories"
import type {
  AdsConversionEventType,
  AdsConversionRuleAudience,
  AdsConversionRuleFrequency,
  AdsConversionRuleValueSource,
} from "@chatbotx.io/database/schema"
import { ruleEquivalenceKey } from "./rule-equivalence"
import {
  type AnyAdsConversionRuleTrigger,
  adsConversionRuleAnyTriggerSchema,
} from "./schema"

/** At most this many suggestions are returned. */
export const MAX_RULE_SUGGESTIONS = 10

/** A rule a seller can apply to a destination; applying it is always an explicit call. */
export type RuleSuggestion = {
  eventType: AdsConversionEventType
  trigger: AnyAdsConversionRuleTrigger
  valueSource: AdsConversionRuleValueSource
  value: string | null
  currency: string | null
  frequency: AdsConversionRuleFrequency
  audience: AdsConversionRuleAudience
  /** How many other destinations already use this rule; 0 for a starter suggestion. */
  usedByCount: number
  origin: "workspace" | "starter"
}

/**
 * Suggestions a workspace without any rule gets: rules that need no ids of the
 * seller's own (a tag or a template would have to be picked first).
 */
const starterRuleSuggestions = [
  {
    eventType: "purchase",
    trigger: { type: "orderStatus", statuses: ["orderPaid"] },
    valueSource: "orderTotal",
    value: null,
    currency: null,
    frequency: "oncePerDay",
    audience: "adAttributed",
    usedByCount: 0,
    origin: "starter",
  },
  {
    eventType: "lead",
    trigger: { type: "contactInfoProvided", fields: ["phone"] },
    valueSource: "none",
    value: null,
    currency: null,
    frequency: "oncePerDay",
    audience: "adAttributed",
    usedByCount: 0,
    origin: "starter",
  },
  {
    eventType: "lead",
    trigger: { type: "contactReplied", firstReplyOnly: true },
    valueSource: "none",
    value: null,
    currency: null,
    frequency: "oncePerDay",
    audience: "adAttributed",
    usedByCount: 0,
    origin: "starter",
  },
] as const satisfies readonly RuleSuggestion[]

type SuggestionFilter = {
  /** Equivalence keys of the rules the target already has. */
  ownKeys: ReadonlySet<string>
  /** Trigger types that can run on the target's channel. */
  supportedTriggerTypes: ReadonlySet<string>
  /** Audiences the target's channel can send for. */
  supportedAudiences: ReadonlySet<AdsConversionRuleAudience>
}

/**
 * The enabled rules of the workspace's other destinations, grouped by the same
 * equivalence key duplicate prevention uses, most used first. The database
 * groups by exact configuration; groups that only differ in the order of their
 * ids merge here, and a destination counts once. Drops what the target already
 * has, triggers and audiences its channel cannot serve and `templateSent` (a template
 * belongs to one integration, so the rule cannot be copied to another).
 */
export function suggestFromOtherDestinations(
  groups: readonly AdsConversionRuleSuggestionGroup[],
  filter: SuggestionFilter,
): RuleSuggestion[] {
  const merged = new Map<
    string,
    { suggestion: RuleSuggestion; destinations: Set<string> }
  >()
  for (const row of groups) {
    const trigger = adsConversionRuleAnyTriggerSchema.safeParse(row.trigger)
    if (
      !trigger.success ||
      trigger.data.type === "templateSent" ||
      !filter.supportedTriggerTypes.has(trigger.data.type) ||
      !filter.supportedAudiences.has(row.audience)
    ) {
      continue
    }
    const key = ruleEquivalenceKey(row)
    if (filter.ownKeys.has(key)) {
      continue
    }
    const group = merged.get(key) ?? {
      suggestion: {
        eventType: row.eventType,
        trigger: trigger.data,
        valueSource: row.valueSource,
        value: row.value,
        currency: row.currency,
        frequency: row.frequency,
        audience: row.audience,
        usedByCount: 0,
        origin: "workspace" as const,
      },
      destinations: new Set<string>(),
    }
    for (const destination of row.destinations) {
      group.destinations.add(destination)
    }
    merged.set(key, group)
  }

  return [...merged.entries()]
    .map(([key, group]) => ({
      key,
      suggestion: { ...group.suggestion, usedByCount: group.destinations.size },
    }))
    .sort(
      (a, b) =>
        b.suggestion.usedByCount - a.suggestion.usedByCount ||
        a.key.localeCompare(b.key),
    )
    .slice(0, MAX_RULE_SUGGESTIONS)
    .map(({ suggestion }) => suggestion)
}

/** The starter suggestions that can run on the channel and the target does not already have. */
export function starterSuggestionsFor(
  filter: SuggestionFilter,
): RuleSuggestion[] {
  return starterRuleSuggestions.filter(
    (starter) =>
      filter.supportedTriggerTypes.has(starter.trigger.type) &&
      !filter.ownKeys.has(ruleEquivalenceKey(starter)),
  )
}

/** What a duplicate warning names: a rule of the same destination, or a trigger that already sends the event. */
export type DuplicateWarning =
  | { kind: "sameRule"; ruleId: string }
  | { kind: "triggerAction"; triggerId: string; triggerName: string }

type TriggerEventMatch = { type: string; sourceIds?: string[] }

/**
 * Per rule trigger, the Triggers-screen events (and the ids a condition must
 * name) that would fire the same thing. Triggers with no Triggers-screen
 * equivalent (a template sent, a keyword matched, the contact replying) have
 * none: they cannot be duplicated by a trigger action.
 */
const triggerEventMatchers = {
  templateSent: () => [],
  keywordMatched: () => [],
  contactReplied: () => [],
  tagApplied: (trigger) => [
    { type: "tagApplied", sourceIds: [...trigger.tagIds] },
  ],
  orderStatus: (trigger) =>
    trigger.statuses
      .filter((status) => status !== "orderUnpaid")
      .map((status) => ({ type: status })),
  contactInfoProvided: (trigger) => [
    { type: "contactInfoUpdated", sourceIds: [...trigger.fields] },
  ],
} satisfies {
  [TType in AnyAdsConversionRuleTrigger["type"]]: (
    trigger: Extract<AnyAdsConversionRuleTrigger, { type: TType }>,
  ) => TriggerEventMatch[]
}

export function duplicateTriggerEvents(
  trigger: AnyAdsConversionRuleTrigger,
): TriggerEventMatch[] {
  // Indexing by the discriminant narrows the parameter to an intersection.
  const matcher = triggerEventMatchers[trigger.type] as (
    trigger: AnyAdsConversionRuleTrigger,
  ) => TriggerEventMatch[]
  return matcher(trigger)
}
