import {
  adsAttentionConditionValueSchema,
  WEBHOOK_ADS_ATTENTION_CONDITION_TYPE,
} from "@chatbotx.io/database/partials"
import { adsAttentionWebhookRepository } from "@chatbotx.io/database/repositories"
import { validationException } from "../errors"

/**
 * The one validation of `adsAttention` conditions, shared by the builder
 * actions and the public API (both save through `webhookService.register` /
 * `updateWithConditions`): at most one per webhook, a valid value (explicit
 * scopes, bounded unique lists, accounts inside selected networks), and
 * every selected ad account known to the workspace (one query).
 */
export async function assertValidAdsAttentionConditions(input: {
  conditions: { type: string; value?: unknown }[]
  workspaceId: string
}): Promise<void> {
  const attentionConditions = input.conditions.filter(
    (condition) => condition.type === WEBHOOK_ADS_ATTENTION_CONDITION_TYPE,
  )
  if (attentionConditions.length === 0) {
    return
  }
  if (attentionConditions.length > 1) {
    throw validationException(
      "conditions",
      "A webhook can have only one adsAttention condition",
    )
  }
  const parsed = adsAttentionConditionValueSchema.safeParse(
    attentionConditions[0].value,
  )
  if (!parsed.success) {
    throw validationException(
      "conditions",
      parsed.error.issues.map((issue) => issue.message).join("; "),
    )
  }
  const { accounts } = parsed.data
  const known = await adsAttentionWebhookRepository.listKnownAccounts({
    workspaceId: input.workspaceId,
    accounts: accounts.map((account) => ({
      network: account.network,
      adAccountKey: account.adAccountId,
    })),
  })
  if (known.length !== accounts.length) {
    throw validationException(
      "conditions",
      "One or more selected ad accounts do not belong to this workspace",
    )
  }
}
