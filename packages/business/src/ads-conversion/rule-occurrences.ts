import type { DatabaseClient } from "@chatbotx.io/database/client"
import { adsConversionRuleRepository } from "@chatbotx.io/database/repositories"
import type {
  AdsConversionEventModel,
  AdsConversionRuleModel,
} from "@chatbotx.io/database/types"
import { logger } from "../logger"
import {
  type RuleOccurrence,
  triggerMatchesOccurrence,
} from "./occurrence-triggers"
import {
  type RuleEventTarget,
  resolveRuleEventTargetsByContact,
  ruleEventValues,
} from "./rule-event-targets"
import { occurrenceRuleSourceEventId } from "./rule-source-event-id"
import { fixedRuleValueSnapshot } from "./rule-value"
import { adsConversionRuleAnyTriggerSchema } from "./schema"
import { type AdsInsertValues, insertPendingConversionEvents } from "./shared"

/** One thing that happened to a contact that tag, keyword, reply or template rules listen to. */
export type OccurrenceSubject = {
  contactId: string
  /** Credit only this chat (the occurrence happened in one conversation); omit to credit every chat of the contact the rule can send for. */
  contactInboxId?: string
  /** The occurrence's own time, which decides the UTC day of an `oncePerDay` rule. */
  occurredAt: Date
  /**
   * The occurrence's persisted identity: a message id (reply, keyword, template
   * sent) or the id minted with a tag link. Never a random value drawn per
   * delivery: it is what makes a redelivery collide with itself.
   */
  occurrenceId: string
  occurrence: RuleOccurrence
}

export const matchingRules = (
  rules: readonly AdsConversionRuleModel[],
  occurrence: RuleOccurrence,
): AdsConversionRuleModel[] =>
  rules.filter((rule) => {
    const trigger = adsConversionRuleAnyTriggerSchema.safeParse(rule.trigger)
    return (
      trigger.success &&
      triggerMatchesOccurrence({ trigger: trigger.data, occurrence })
    )
  })

/** The identity of the first reply of a chat, whichever message it was. */
const FIRST_REPLY_OCCURRENCE_ID = "first"

/**
 * What a rule keys an `everyOccurrence` row on. A first-reply-only rule fires
 * once per chat whatever the frequency: a comment never advances the contact's
 * incoming timestamp, so every comment of a contact that never wrote can look
 * "first", and two first messages can be processed at once; one shared identity
 * makes them collide into one row. `oncePerDay` keys ignore it (they stay the
 * per-day keys existing rows use).
 */
const keyOccurrenceId = (
  rule: AdsConversionRuleModel,
  subject: OccurrenceSubject,
): string => {
  const trigger = adsConversionRuleAnyTriggerSchema.safeParse(rule.trigger)
  return subject.occurrence.type === "contactReplied" &&
    trigger.success &&
    trigger.data.type === "contactReplied" &&
    trigger.data.firstReplyOnly
    ? FIRST_REPLY_OCCURRENCE_ID
    : subject.occurrenceId
}

/**
 * Auto send for the tag, keyword, reply and template triggers, run INSIDE the
 * transaction of the write that made the occurrence happen (the tag link, the
 * persisted inbound message, the delivered template), so the occurrence is stored
 * with it or not at all: a crash or a failed enqueue after the commit loses
 * nothing, the pending redrive delivers the rows. A pending conversion is stored
 * for every enabled rule that listens to the occurrence, for each chat of the
 * contact the rule can send for (`resolveRuleEventTargetsByContact`); the key
 * follows the rule's `frequency` (see `occurrenceRuleSourceEventId`). The rows
 * are returned so the caller can enqueue them after the commit.
 *
 * Nothing is cached: a stale "no rule" would commit the occurrence without its
 * row (the contact-info evaluator's rule). The cost with no rule listening is one
 * indexed rule query per distinct trigger type in the call; the contact, its
 * chats and the attribution are read only when a rule matches. A failure here
 * fails the source write, by design: that is the durability being bought.
 */
export async function recordRuleOccurrences(
  tx: DatabaseClient,
  input: {
    workspaceId: string
    subjects: OccurrenceSubject[]
    /** Rules the caller has just read (by trigger type), so this call does not read them again. */
    knownRulesByType?: ReadonlyMap<string, AdsConversionRuleModel[]>
  },
): Promise<AdsConversionEventModel[]> {
  const { workspaceId, subjects, knownRulesByType } = input
  if (subjects.length === 0) {
    return []
  }

  try {
    const triggerTypes = [
      ...new Set(subjects.map((subject) => subject.occurrence.type)),
    ]
    const rulesByType = new Map<string, AdsConversionRuleModel[]>()
    for (const triggerType of triggerTypes) {
      rulesByType.set(
        triggerType,
        knownRulesByType?.get(triggerType) ??
          (await adsConversionRuleRepository.listEnabledByTriggerType(
            { workspaceId, triggerType },
            tx,
          )),
      )
    }

    const matched = subjects.map((subject) => ({
      subject,
      rules: matchingRules(
        rulesByType.get(subject.occurrence.type) ?? [],
        subject.occurrence,
      ),
    }))
    const listening = matched.filter(({ rules }) => rules.length > 0)
    if (listening.length === 0) {
      return []
    }

    // One batched resolution per chat scope (almost always a single one).
    const scopes = [
      ...new Set(listening.map(({ subject }) => subject.contactInboxId)),
    ]
    const targetsByScope = new Map<
      string | undefined,
      Map<string, RuleEventTarget[]>
    >()
    for (const scope of scopes) {
      const inScope = listening.filter(
        ({ subject }) => subject.contactInboxId === scope,
      )
      targetsByScope.set(
        scope,
        await resolveRuleEventTargetsByContact(
          {
            workspaceId,
            contactIds: [
              ...new Set(inScope.map(({ subject }) => subject.contactId)),
            ],
            rules: [...new Set(inScope.flatMap(({ rules }) => rules))],
            contactInboxId: scope,
          },
          tx,
        ),
      )
    }

    const pending: AdsInsertValues[] = []
    for (const { subject, rules } of listening) {
      const targets =
        targetsByScope.get(subject.contactInboxId)?.get(subject.contactId) ?? []
      for (const target of targets) {
        for (const rule of target.rules.filter((scoped) =>
          rules.includes(scoped),
        )) {
          pending.push(
            ruleEventValues(workspaceId, target, {
              eventType: rule.eventType,
              sourceEventId: occurrenceRuleSourceEventId({
                ruleId: rule.id,
                attributionId: target.contactInboxId,
                frequency: rule.frequency,
                occurredAt: subject.occurredAt,
                occurrenceId: keyOccurrenceId(rule, subject),
              }),
              occurredAt: subject.occurredAt,
              ...fixedRuleValueSnapshot(rule),
            }),
          )
        }
      }
    }
    // One batch for every occurrence of the call: the queries do not grow with
    // the number of contacts, targets or rules.
    const stored = await insertPendingConversionEvents(pending, tx)
    return stored
  } catch (error) {
    logger.error(
      { err: error, workspaceId },
      "ads conversion: could not record a rule occurrence; the source write fails with it",
    )
    throw error
  }
}
