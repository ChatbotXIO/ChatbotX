import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  adsConversionRuleRepository,
  contactInboxRepository,
} from "@chatbotx.io/database/repositories"
import type { AdsConversionContactInfoField } from "@chatbotx.io/database/schema"
import type {
  AdsConversionEventModel,
  AdsConversionRuleModel,
} from "@chatbotx.io/database/types"
import { channelTypes } from "@chatbotx.io/utils/channel"
import {
  type ContactInfoChange,
  type ContactInfoProvenance,
  contactInfoProvenanceFiresOccurrence,
} from "../contact/contact-info-changes"
import { logger } from "../logger"
import { resolveRuleEventTargets, ruleEventValues } from "./rule-event-targets"
import { contactInfoRuleSourceEventId } from "./rule-source-event-id"
import { fixedRuleValueSnapshot } from "./rule-value"
import { adsConversionRuleAnyTriggerSchema } from "./schema"
import { insertPendingConversionEvent } from "./shared"

export type RecordContactInfoOccurrencesInput = {
  workspaceId: string
  contactId: string
  /** The phone/email values that changed in the write (`collectContactInfoChanges`). */
  changes: ContactInfoChange[]
  provenance: ContactInfoProvenance
}

/**
 * Whether a change gave the contact a value it did not have. A webchat guest
 * is created with its guest conversation id as a placeholder email, so a real
 * email replacing exactly that id is the first one.
 */
async function wasEmpty(
  input: { contactId: string; change: ContactInfoChange },
  tx: DatabaseClient,
): Promise<boolean> {
  const { contactId, change } = input
  if (change.oldValue === null) {
    return true
  }
  return (
    change.infoType === "email" &&
    (await contactInboxRepository.existsByContactChannelSourceId(
      {
        contactId,
        channel: channelTypes.enum.webchat,
        sourceId: change.oldValue,
      },
      tx,
    ))
  )
}

const listedFields = (
  rule: AdsConversionRuleModel,
): readonly AdsConversionContactInfoField[] => {
  const trigger = adsConversionRuleAnyTriggerSchema.safeParse(rule.trigger)
  return trigger.success && trigger.data.type === "contactInfoProvided"
    ? trigger.data.fields
    : []
}

/**
 * Auto send for the `contactInfoProvided` trigger, run INSIDE the transaction
 * of the contact write so the occurrence is stored with it or not at all: a
 * best-effort event bus could lose it. A pending conversion is stored for every
 * enabled rule that listens to a phone or email that went from empty to set, for
 * each chat of the contact the rule can send for
 * (`resolveRuleEventTargetsByContact`); changing an existing value sends
 * nothing. The rows are returned so a caller that owns the transaction can
 * enqueue them once it commits; otherwise the pending redrive does.
 *
 * Nothing is cached: a stale "no rule" would commit the change without its
 * occurrence. A write that changed no phone/email, or whose provenance is not a
 * customer's or a member's, costs no query; any other costs one indexed rule
 * query, and the rest only when a rule exists. A failure here fails the write,
 * by design: that is the durability being bought.
 */
export async function recordContactInfoOccurrences(
  tx: DatabaseClient,
  input: RecordContactInfoOccurrencesInput,
): Promise<AdsConversionEventModel[]> {
  const { workspaceId, contactId, changes, provenance } = input
  if (
    changes.length === 0 ||
    !contactInfoProvenanceFiresOccurrence[provenance]
  ) {
    return []
  }

  try {
    const rules = await adsConversionRuleRepository.listEnabledByTriggerType(
      { workspaceId, triggerType: "contactInfoProvided" },
      tx,
    )
    if (rules.length === 0) {
      return []
    }

    const provided = new Set<AdsConversionContactInfoField>()
    for (const change of changes) {
      if (await wasEmpty({ contactId, change }, tx)) {
        provided.add(change.infoType)
      }
    }
    const matched = rules.filter((rule) =>
      listedFields(rule).some((field) => provided.has(field)),
    )

    const targets = await resolveRuleEventTargets(
      { workspaceId, contactId, rules: matched },
      tx,
    )

    const occurredAt = new Date()
    const stored: AdsConversionEventModel[] = []
    for (const target of targets) {
      for (const rule of target.rules) {
        const infoTypes = listedFields(rule).filter((field) =>
          provided.has(field),
        )
        for (const infoType of infoTypes) {
          const result = await insertPendingConversionEvent(
            ruleEventValues(workspaceId, target, {
              eventType: rule.eventType,
              sourceEventId: contactInfoRuleSourceEventId({
                ruleId: rule.id,
                infoType,
                contactInboxId: target.contactInboxId,
              }),
              occurredAt,
              ...fixedRuleValueSnapshot(rule),
            }),
            tx,
          )
          if (result?.inserted) {
            stored.push(result.inserted)
          }
        }
      }
    }
    return stored
  } catch (error) {
    logger.error(
      { err: error, workspaceId, contactId },
      "ads conversion: could not record a contact info occurrence; the contact write fails with it",
    )
    throw error
  }
}
