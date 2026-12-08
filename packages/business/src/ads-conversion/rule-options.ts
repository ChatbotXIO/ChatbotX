import { z } from "zod"
import { automatedResponseService } from "../automated-response/service"
import { messengerMessageTemplateService } from "../messenger-message-template/service"
import type { IdLabel } from "../select-labels-by-ids"
import { tagService } from "../tag/service"
import { whatsappMessageTemplateService } from "../whatsapp-message-template/service"
import { ruleTemplateSources } from "./rule-template-sources"
import { MAX_RULE_TRIGGER_LABEL_IDS } from "./schema"

/** Rows a picker shows per search; narrowing the search finds the rest. */
export const RULE_OPTIONS_LIMIT = 50

/** What a rule's trigger names: tags, keyword rules, or the templates of one destination. */
export const ruleOptionKinds = ["tags", "keywords", "templates"] as const
export type RuleOptionKind = (typeof ruleOptionKinds)[number]

export const searchRuleOptionsInput = z.object({
  workspaceId: z.string(),
  kind: z.enum(ruleOptionKinds),
  search: z.string().trim().max(100).optional(),
  /** Templates belong to one destination: its integration, by channel. */
  template: z
    .object({
      channel: z.enum(["whatsapp", "messenger"]),
      integrationId: z.string(),
    })
    .optional(),
})
export type SearchRuleOptionsInput = z.infer<typeof searchRuleOptionsInput>

const matches = (label: string, search: string | undefined): boolean =>
  !search || label.toLowerCase().includes(search.toLowerCase())

/**
 * The values a rule trigger can be picked from, for what the member typed: tags
 * and keyword rules through the same searches the contact filters use, and the
 * approved templates of the one destination the rule is for. At most one page;
 * a narrower search finds the rest.
 */
export async function searchRuleOptions(
  input: SearchRuleOptionsInput,
): Promise<IdLabel[]> {
  const { workspaceId, search } = input
  if (input.kind === "tags") {
    const { data } = await tagService.listOptions({
      workspaceId,
      name: search ?? null,
      page: 1,
      perPage: RULE_OPTIONS_LIMIT,
    })
    return data.map(({ id, name }) => ({ id, name }))
  }
  if (input.kind === "keywords") {
    const rules = await automatedResponseService.listKeywordOptions({
      workspaceId,
      search: search ?? "",
      limit: RULE_OPTIONS_LIMIT,
    })
    return rules.map((rule) => ({
      id: rule.id,
      name: rule.keywords.join(", ") || `#${rule.id}`,
    }))
  }
  const { template } = input
  if (!template) {
    return []
  }
  const templates =
    (await ruleTemplateSources[template.channel]?.listApproved({
      workspaceId,
      integrationId: template.integrationId,
    })) ?? []
  return templates
    .map((row) => ({ id: row.id, name: `${row.name} (${row.language})` }))
    .filter(({ name }) => matches(name, search))
    .slice(0, RULE_OPTIONS_LIMIT)
}

export const ruleTriggerLabelsInput = z.object({
  workspaceId: z.string(),
  tagIds: z.array(z.string()).max(MAX_RULE_TRIGGER_LABEL_IDS).default([]),
  keywordIds: z.array(z.string()).max(MAX_RULE_TRIGGER_LABEL_IDS).default([]),
  templateIds: z.array(z.string()).max(MAX_RULE_TRIGGER_LABEL_IDS).default([]),
})
export type RuleTriggerLabelsInput = z.input<typeof ruleTriggerLabelsInput>

export type RuleTriggerLabels = Record<RuleOptionKind, IdLabel[]>

/**
 * Names for the tags, keyword rules and templates the given rules point at: one
 * keyed read per kind, however many rules there are. An id missing from the
 * result no longer exists.
 */
export async function resolveRuleTriggerLabels(
  rawInput: RuleTriggerLabelsInput,
): Promise<RuleTriggerLabels> {
  const { workspaceId, tagIds, keywordIds, templateIds } =
    ruleTriggerLabelsInput.parse(rawInput)
  const [tags, keywords, whatsapp, messenger] = await Promise.all([
    tagService.findManyByIds({ workspaceId, ids: [...new Set(tagIds)] }),
    automatedResponseService.listKeywordLabelsByIds({
      workspaceId,
      ids: [...new Set(keywordIds)],
    }),
    whatsappMessageTemplateService.listLabelsByIds({
      workspaceId,
      ids: [...new Set(templateIds)],
    }),
    messengerMessageTemplateService.listLabelsByIds({
      workspaceId,
      ids: [...new Set(templateIds)],
    }),
  ])
  return {
    tags: tags.map(({ id, name }) => ({ id, name })),
    keywords,
    templates: [...whatsapp, ...messenger],
  }
}
