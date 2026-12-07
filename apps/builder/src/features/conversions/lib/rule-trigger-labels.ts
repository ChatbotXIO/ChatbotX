import type { AdsConversionRuleResource } from "@chatbotx.io/business"
import {
  type AnyAdsConversionRuleTrigger,
  MAX_RULE_TRIGGER_LABEL_IDS,
} from "@chatbotx.io/business/ads-conversion/schema"

type IdLabel = { id: string; name: string }

/** The names of what triggers point at, as `conversionsAPI.getRuleTriggerLabels` returns them. */
export type RuleTriggerNames = {
  tags: IdLabel[]
  keywords: IdLabel[]
  templates: IdLabel[]
}

/** The ids a set of rules' triggers name, by kind: what one labels read asks for. */
export function triggerIdsOf(triggers: readonly AnyAdsConversionRuleTrigger[]) {
  const tagIds = new Set<string>()
  const keywordIds = new Set<string>()
  const templateIds = new Set<string>()
  for (const trigger of triggers) {
    if (trigger.type === "tagApplied") {
      for (const id of trigger.tagIds) {
        tagIds.add(id)
      }
    } else if (trigger.type === "keywordMatched") {
      for (const id of trigger.automatedResponseIds) {
        keywordIds.add(id)
      }
    } else if (trigger.type === "templateSent") {
      for (const id of trigger.templateIds) {
        templateIds.add(id)
      }
    }
  }
  return {
    tagIds: [...tagIds],
    keywordIds: [...keywordIds],
    templateIds: [...templateIds],
  }
}

/**
 * The ids of `triggerIdsOf` in reads of at most `MAX_RULE_TRIGGER_LABEL_IDS` ids
 * per kind, so a page of rules that names more never makes a read the server
 * refuses. At least one read, however few ids there are.
 */
export function triggerIdChunksOf(
  ids: ReturnType<typeof triggerIdsOf>,
): ReturnType<typeof triggerIdsOf>[] {
  const chunkCount = Math.max(
    1,
    ...Object.values(ids).map((list) =>
      Math.ceil(list.length / MAX_RULE_TRIGGER_LABEL_IDS),
    ),
  )
  return Array.from({ length: chunkCount }, (_, index) => {
    const at = index * MAX_RULE_TRIGGER_LABEL_IDS
    const slice = (list: string[]) =>
      list.slice(at, at + MAX_RULE_TRIGGER_LABEL_IDS)
    return {
      tagIds: slice(ids.tagIds),
      keywordIds: slice(ids.keywordIds),
      templateIds: slice(ids.templateIds),
    }
  })
}

/** "VIP, Lead": what the trigger names, or nothing for a trigger that names nothing (a name that is gone shows its id). */
export const triggerNamesOf = (
  trigger: AnyAdsConversionRuleTrigger,
  names: RuleTriggerNames | undefined,
): string =>
  describeTriggerDetail(trigger, {
    tags: names?.tags ?? [],
    keywords: names?.keywords ?? [],
    templates: names?.templates ?? [],
  })

function describeTriggerDetail(
  trigger: AdsConversionRuleResource["trigger"],
  data: {
    // The templateSent picker is channel-sourced (Amendment A1): whatsapp
    // rules resolve names from WABA-synced templates, messenger rules from
    // the workspace's Messenger message templates. Instagram has no
    // templateSent option, so it never reads either list.
    templates: IdLabel[]
    tags: IdLabel[]
    /** Keyword rules, labelled by their keywords. */
    keywords: IdLabel[]
  },
): string {
  const namesOf = (ids: string[], labels: IdLabel[]) =>
    ids
      .map((id) => labels.find((label) => label.id === id)?.name ?? id)
      .join(", ")
  switch (trigger.type) {
    case "templateSent":
      return namesOf(trigger.templateIds, data.templates)
    case "tagApplied":
      return namesOf(trigger.tagIds, data.tags)
    case "keywordMatched":
      return namesOf(trigger.automatedResponseIds, data.keywords)
    case "contactReplied":
      return ""
    default:
      return ""
  }
}
