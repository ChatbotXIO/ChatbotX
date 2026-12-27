import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  ADS_ATTENTION_ACCOUNT_SUBJECT,
  type AdvertisingNetwork,
} from "@chatbotx.io/database/partials"
import { adsAttentionRepository } from "@chatbotx.io/database/repositories"
import { ATTENTION_RULES, type AttentionVerdict } from "./classification"
import { isAdsAttentionEnabled } from "./keys"
import { applySubjectVerdicts, writeBillingContribution } from "./writer"

/** One account a discovery pass read, with the status the network sent. */
export type DiscoveredAccountStatus = {
  accountKey: string
  providerStatus: string | null
}

const isSameContribution = (
  stored: { verdict: string; reasonCode: string | null } | undefined,
  verdict: AttentionVerdict,
): boolean =>
  (stored?.verdict ?? "unknown") === verdict.state &&
  (stored?.reasonCode ?? null) ===
    (verdict.state === "failing" ? verdict.reasonCode : null)

/**
 * Called by discovery inside its source-mutating write (under the gates of
 * every account of the network, fenced by its claim), for the accounts the
 * pass read: `accountUnavailable` and discovery's billing contribution from
 * each account's own status. Only an account the pass read is judged (a
 * positive status, complete or cut listing); an account it did not see keeps
 * its items (absence never resolves). Reads are batched; only changes write.
 */
export async function recordDiscoveredAccountsAttention(
  tx: DatabaseClient,
  input: {
    workspaceId: string
    network: AdvertisingNetwork
    accounts: readonly DiscoveredAccountStatus[]
    now: Date
  },
): Promise<void> {
  const rules = ATTENTION_RULES[input.network]
  if (
    !(isAdsAttentionEnabled() && rules.isEnabled) ||
    input.accounts.length === 0
  ) {
    return
  }
  const { openAccountItems, contributions } =
    await adsAttentionRepository.listAccountAttention(
      {
        workspaceId: input.workspaceId,
        network: input.network,
        adAccountKeys: input.accounts.map((account) => account.accountKey),
      },
      tx,
    )
  const contributionByAccountKey = new Map(
    contributions.map((contribution) => [
      contribution.adAccountKey,
      {
        verdict: contribution.discoveryBillingVerdict,
        reasonCode: contribution.discoveryBillingReasonCode,
      },
    ]),
  )
  const openItemsByAccountKey = Map.groupBy(
    openAccountItems,
    (item) => item.adAccountKey,
  )
  for (const account of input.accounts) {
    const key = {
      workspaceId: input.workspaceId,
      network: input.network,
      adAccountKey: account.accountKey,
    }
    await applySubjectVerdicts(
      tx,
      key,
      [
        {
          subjectKey: ADS_ATTENTION_ACCOUNT_SUBJECT,
          kind: "accountUnavailable",
          verdict: rules.judgeAccountAvailability(account.providerStatus),
        },
      ],
      openItemsByAccountKey.get(account.accountKey) ?? [],
      { observedAt: input.now, source: "discovery" },
    )
    const billingVerdict = rules.judgeAccountBilling(account.providerStatus)
    if (
      !isSameContribution(
        contributionByAccountKey.get(account.accountKey),
        billingVerdict,
      )
    ) {
      await writeBillingContribution(
        tx,
        key,
        "discovery",
        billingVerdict,
        input.now,
      )
    }
  }
}
