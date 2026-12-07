import type { ConversionDestinationItem } from "@chatbotx.io/business"

/** The column of a rule that names its channel's integration. */
const ruleIntegrationColumn = {
  messenger: "integrationMessengerId",
  instagram: "integrationInstagramId",
  whatsapp: "integrationWhatsappId",
} as const

type RuleColumn =
  (typeof ruleIntegrationColumn)[keyof typeof ruleIntegrationColumn]

/** The workspace's rules that belong to this destination's own integration. */
export function ownRulesOf<TRule extends Record<RuleColumn, string | null>>(
  rules: TRule[],
  destination: Pick<ConversionDestinationItem, "channel" | "integrationId">,
): TRule[] {
  if (!destination.channel) {
    return []
  }
  const column = ruleIntegrationColumn[destination.channel]
  return rules.filter((rule) => rule[column] === destination.integrationId)
}

/** The channel and integration a rule reports through (what its template picker is filtered by); null when it names none. */
export function integrationOfRule(
  rule: Record<RuleColumn, string | null> & { channel: string },
): {
  channel: "messenger" | "instagram" | "whatsapp"
  integrationId: string
} | null {
  for (const channel of ["messenger", "instagram", "whatsapp"] as const) {
    const integrationId = rule[ruleIntegrationColumn[channel]]
    if (integrationId) {
      return { channel, integrationId }
    }
  }
  return null
}
