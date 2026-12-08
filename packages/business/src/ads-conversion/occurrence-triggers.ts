import type {
  AnyAdsConversionRuleTrigger,
  EvaluateConversionTriggerOccurrence,
} from "./schema"

/** What happened that rules on a tag, keyword, reply or template listen to. */
export type RuleOccurrence =
  | EvaluateConversionTriggerOccurrence
  | { type: "templateSent"; templateId: string }

type OrderStatusTrigger = Extract<
  AnyAdsConversionRuleTrigger,
  { type: "orderStatus" }
>
type ContactInfoTrigger = Extract<
  AnyAdsConversionRuleTrigger,
  { type: "contactInfoProvided" }
>
export type OccurrenceTrigger = Exclude<
  AnyAdsConversionRuleTrigger,
  OrderStatusTrigger | ContactInfoTrigger
>

type TriggerHandlerInput = {
  trigger: AnyAdsConversionRuleTrigger
  occurrence: RuleOccurrence
}

type TriggerHandler = (input: TriggerHandlerInput) => boolean

// Handlers of the triggers evaluated from an occurrence (a template sent, a
// tag applied, ...). `orderStatus` / `contactInfoProvided` are not here: they
// have their own evaluators (`recordOrderOccurrences`,
// `recordContactInfoOccurrences`).
const triggerHandlers = {
  templateSent: ({ trigger, occurrence }) =>
    trigger.type === "templateSent" &&
    occurrence.type === "templateSent" &&
    trigger.templateIds.includes(occurrence.templateId),
  tagApplied: ({ trigger, occurrence }) =>
    trigger.type === "tagApplied" &&
    occurrence.type === "tagApplied" &&
    trigger.tagIds.includes(occurrence.tagId),
  keywordMatched: ({ trigger, occurrence }) =>
    trigger.type === "keywordMatched" &&
    occurrence.type === "keywordMatched" &&
    trigger.automatedResponseIds.includes(occurrence.automatedResponseId),
  contactReplied: ({ trigger, occurrence }) =>
    trigger.type === "contactReplied" &&
    occurrence.type === "contactReplied" &&
    (trigger.firstReplyOnly ? occurrence.isFirstReply : true),
} satisfies Record<OccurrenceTrigger["type"], TriggerHandler>

export const isOccurrenceTrigger = (
  trigger: AnyAdsConversionRuleTrigger,
): trigger is OccurrenceTrigger => trigger.type in triggerHandlers

/**
 * Whether an occurrence fires `trigger`. A stored `orderStatus` /
 * `contactInfoProvided` rule never matches an occurrence, so the occurrence
 * evaluators neither crash on nor emit for it.
 */
export function triggerMatchesOccurrence(input: TriggerHandlerInput): boolean {
  const { trigger } = input
  return isOccurrenceTrigger(trigger) && triggerHandlers[trigger.type](input)
}
