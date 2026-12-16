import type { FacebookAdAccount } from "@chatbotx.io/integration-facebook-ads"
import { mapWithConcurrency } from "@chatbotx.io/utils"
import type { AdsEligibleChannelType } from "@chatbotx.io/utils/channel"
import { getCachedAdAccounts } from "../integration-facebook-ads/graph-reads"
import { integrationFacebookAdsService } from "../integration-facebook-ads/service"
import { logger } from "../logger"
import { listCachedMessagingAdAccounts } from "../messaging-ads-connection/graph-reads"
import { messagingAdsConnectionService } from "../messaging-ads-connection/service"

// Facebook Graph API enforces per-access-token rate limits; capping the
// per-integration-connection fan-out keeps a channel with many connected
// integrations from bursting past them while resolving "All accounts".
// Mirrors AD_INSIGHTS_FETCH_CONCURRENCY in ./service.ts.
const CHANNEL_AD_ACCOUNTS_FETCH_CONCURRENCY = 5

/**
 * Where one ad account in the union came from — INTERNAL to this module and
 * its callers (Codex MED-5): the oRPC layer strips this before responding,
 * the UI never needs it. `service.ts` reads `sources[0]` to route each
 * selected account's spend fetch to the token that can see it.
 */
export type AdAccountSource =
  | { kind: "messaging"; integrationId: string }
  | { kind: "workspace" }

export type ChannelAdAccount = FacebookAdAccount & {
  /** Every source this account was listed under — at least one. Dedup keeps
   * every source (never just the first) so a later consumer can fail over
   * to a second valid token; `sources[0]` is only "first listing source
   * wins" for routing, not a claim that it's the only one. */
  sources: AdAccountSource[]
}

type AccountEntry = { account: FacebookAdAccount; source: AdAccountSource }

export function connectionIntegrationId(connection: {
  integrationWhatsappId: string | null
  integrationMessengerId: string | null
  integrationInstagramId: string | null
}): string | null {
  return (
    connection.integrationWhatsappId ??
    connection.integrationMessengerId ??
    connection.integrationInstagramId ??
    null
  )
}

async function listMessagingAccountsForIntegration(input: {
  workspaceId: string
  channel: AdsEligibleChannelType
  integrationId: string
}): Promise<AccountEntry[]> {
  try {
    const accounts = await listCachedMessagingAdAccounts(input)
    const source: AdAccountSource = {
      kind: "messaging",
      integrationId: input.integrationId,
    }
    return accounts.map((account) => ({ account, source }))
  } catch (error) {
    // Every per-source failure is warn + skip — never fails the whole union
    // (a reconnect-needed integration must not blank out every other
    // integration's accounts, or the workspace-wide fallback).
    logger.warn(
      {
        err: error,
        workspaceId: input.workspaceId,
        channel: input.channel,
        integrationId: input.integrationId,
      },
      "Failed to load ad accounts for a channel integration's messaging-ads connection",
    )
    return []
  }
}

async function listWorkspaceWideAccounts(
  workspaceId: string,
): Promise<AccountEntry[]> {
  // Absence is a STATE, not a failure. Most workspaces have no workspace-wide
  // `IntegrationFacebookAds` at all now that each box connects its own token,
  // so this leg simply has nothing to contribute — checked up front with the
  // non-throwing lookup rather than by catching what `getCachedAdAccounts`
  // throws (it reaches `findByWorkspaceIdOrFail`). Catching it worked, but
  // logged `WARN "Facebook Ads integration not found"` with a full stack on
  // EVERY ordinary dashboard load: noise that reads like a real fault, buries
  // the failures that are real, and sent at least one debugging session
  // chasing it as if it were the cause of an unrelated crash.
  try {
    const integration =
      await integrationFacebookAdsService.findByWorkspaceId(workspaceId)
    if (!integration) {
      return []
    }

    const accounts = await getCachedAdAccounts(workspaceId)
    return accounts.map((account) => ({
      account,
      source: { kind: "workspace" as const },
    }))
  } catch (error) {
    // Reached only for a genuine fault — an expired/invalid token, a decrypt
    // failure, a Graph API error. Warn + skip so one broken source never
    // blanks out the whole union.
    logger.warn(
      { err: error, workspaceId },
      "Failed to load the workspace-wide Facebook Ads account list for the channel ad-account union",
    )
    return []
  }
}

function dedupeById(entries: AccountEntry[]): ChannelAdAccount[] {
  const byId = new Map<string, ChannelAdAccount>()
  for (const { account, source } of entries) {
    const existing = byId.get(account.id)
    if (existing) {
      existing.sources.push(source)
      continue
    }
    byId.set(account.id, { ...account, sources: [source] })
  }
  return [...byId.values()]
}

/** The integration ids a call narrows to: the list, else the single id; `undefined` = no narrowing. */
function requestedIntegrationIds(
  input: ResolveChannelAdAccountSourcesInput,
): string[] | undefined {
  if (input.integrationIds?.length) {
    return input.integrationIds
  }
  return input.integrationId ? [input.integrationId] : undefined
}

export type ResolveChannelAdAccountSourcesInput = {
  workspaceId: string
  channel: AdsEligibleChannelType
  integrationId?: string
  /** Several integrations; wins over `integrationId`. See below. */
  integrationIds?: string[]
}

/**
 * The Ads dashboard's channel-wide ad-account union (Codex HIGH-2/plan Phase
 * 1) — the shared union used by the dashboard, the private `adsAPI`, and the
 * public `/v1/ads/{channel}/ad-accounts` endpoint.
 *
 * - `integrationIds` (several) or `integrationId` (one) given -> narrows to
 *   those channel integrations' own messaging-ads connections (no
 *   workspace-wide fallback), deduped by ad-account id (each one's
 *   `channel:integrationId` cache is reused, no extra Graph traffic on a
 *   re-render). Integrations this workspace does not own are skipped.
 * - Otherwise -> unions every connected integration's messaging-ads
 *   connection for the channel PLUS the workspace-wide `IntegrationFacebookAds`
 *   fallback (legacy compat — Decision #1 in the plan), deduped by
 *   ad-account id. Every source's failure is isolated (warn + skip); the
 *   union never fails wholesale because one token needs reconnecting.
 */
export async function resolveChannelAdAccountSources(
  input: ResolveChannelAdAccountSourcesInput,
): Promise<ChannelAdAccount[]> {
  // BOTH branches resolve the workspace's ACTIVE connections first.
  // The narrowed branch must not go straight to the cached account list:
  // `listCachedMessagingAdAccounts` keys Redis by `channel:integrationId`
  // only, so a warm cache would serve a FOREIGN workspace's integrationId
  // (cross-workspace read) or an `invalid` connection's stale list. Checking
  // membership in this workspace-scoped, active-only list closes both.
  const connections = await messagingAdsConnectionService.listForChannel({
    workspaceId: input.workspaceId,
    channel: input.channel,
  })

  const requestedIds = requestedIntegrationIds(input)
  if (requestedIds) {
    const ownedIds = new Set(
      connections.flatMap((connection) => {
        const id = connectionIntegrationId(connection)
        return id ? [id] : []
      }),
    )
    const results = await mapWithConcurrency(
      requestedIds.filter((id) => ownedIds.has(id)),
      CHANNEL_AD_ACCOUNTS_FETCH_CONCURRENCY,
      (integrationId) =>
        listMessagingAccountsForIntegration({
          workspaceId: input.workspaceId,
          channel: input.channel,
          integrationId,
        }),
    )
    return dedupeById(
      results.flatMap((result) =>
        result.status === "fulfilled" ? result.value : [],
      ),
    )
  }

  const [connectionResults, workspaceEntries] = await Promise.all([
    mapWithConcurrency(
      connections,
      CHANNEL_AD_ACCOUNTS_FETCH_CONCURRENCY,
      (connection) => {
        const integrationId = connectionIntegrationId(connection)
        if (!integrationId) {
          return Promise.resolve<AccountEntry[]>([])
        }
        return listMessagingAccountsForIntegration({
          workspaceId: input.workspaceId,
          channel: input.channel,
          integrationId,
        })
      },
    ),
    listWorkspaceWideAccounts(input.workspaceId),
  ])

  const messagingEntries = connectionResults.flatMap((result) =>
    result.status === "fulfilled" ? result.value : [],
  )

  return dedupeById([...messagingEntries, ...workspaceEntries])
}
