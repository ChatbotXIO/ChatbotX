import type {
  AdvertisingNetwork,
  MessagingAdChannel,
} from "@chatbotx.io/database/partials"
import { adsAttentionReadRepository } from "@chatbotx.io/database/repositories"
import { META_AD_ACCOUNT_ID_RE } from "../ads-analytics/ad-performance-report-schema"
import { resolveReportingSources } from "../ads-analytics/reporting-sources"
import { adsSyncException } from "../ads-sync/errors"
import { getMessagingAdAccountDetailsWithBlocker } from "../messaging-ads/account-details"
import { ATTENTION_RULES } from "./classification"
import { adsAttentionException } from "./errors"
import type { AdAccountCheck, CheckAdAccountInput } from "./schema"

type AccountCheckInput = Omit<
  CheckAdAccountInput,
  "channel" | "integrationId" | "refresh"
> & {
  workspaceId: string
  connection: { channel: MessagingAdChannel; integrationId: string } | null
  forceRefresh: boolean
}

/**
 * The channel connection whose own account list names the account (the first
 * in read order), or null only when every channel connection's list was read
 * to its end without it. A channel list that failed now (timeout, throttle)
 * or was cut at the row bound proves nothing, so that case is a retryable
 * error, never "no connection" (which tells the caller to reconnect).
 */
async function findListingConnection(
  workspaceId: string,
  adAccountId: string,
): Promise<AccountCheckInput["connection"]> {
  const sources = await resolveReportingSources(workspaceId, {
    includeUnselected: true,
  })
  for (const source of sources.listedSourcesFor(adAccountId)) {
    if (source.kind === "channel") {
      return { channel: source.channel, integrationId: source.integrationId }
    }
  }
  const verifiedSourceIds = new Set(
    sources.verifiedSources.map((source) => source.id),
  )
  const hasUnreadChannelList =
    sources.unreadSources.some(({ ref }) => ref.kind === "channel") ||
    sources
      .candidatesFor(adAccountId)
      .some(
        (source) =>
          source.kind === "channel" && !verifiedSourceIds.has(source.id),
      )
  if (hasUnreadChannelList) {
    throw adsAttentionException("adAccountListUnavailable")
  }
  return null
}

/**
 * Meta: the account read live through a channel connection (cached up to 5
 * minutes, the account-details cache of the ad creation wizard) and judged by
 * `adAccountBlockerOf` with the connection user's `user_tasks`. The wizard and
 * the ad create path read and judge through the same functions
 * (`getMessagingAdAccountDetailsWithBlocker`, `assertAdAccountReady`).
 */
async function checkMetaAdAccount(
  input: AccountCheckInput,
): Promise<AdAccountCheck> {
  const connection =
    input.connection ??
    (await findListingConnection(input.workspaceId, input.adAccountId))
  if (!connection) {
    throw adsAttentionException("adAccountNoConnection")
  }
  const details = await getMessagingAdAccountDetailsWithBlocker({
    workspaceId: input.workspaceId,
    ...connection,
    adAccountId: input.adAccountId,
    forceRefresh: input.forceRefresh,
  })
  return {
    network: input.network,
    adAccountId: input.adAccountId,
    ready: details.blocker === null,
    checkedBy: "liveRead",
    accountStatus: String(details.accountStatus),
    connection,
    blockers: details.blocker
      ? [{ reason: details.blocker, fixUrl: null }]
      : [],
  }
}

/** Networks whose account is read live; every other one is judged from the account as the last sync stored it. */
/** The ad account id each network uses: Meta `act_<digits>` (it becomes a Graph path), Google and TikTok digits. */
const AD_ACCOUNT_ID_PATTERN: Record<AdvertisingNetwork, RegExp> = {
  meta: META_AD_ACCOUNT_ID_RE,
  google: /^\d+$/,
  tiktok: /^\d+$/,
}

const LIVE_ACCOUNT_CHECKS: Partial<
  Record<
    AdvertisingNetwork,
    (input: AccountCheckInput) => Promise<AdAccountCheck>
  >
> = {
  meta: checkMetaAdAccount,
}

/**
 * Google, TikTok: only what PR 1's sync already stores. Access lost blocks;
 * the account status blocks when the network's attention rules call it
 * unavailable (TikTok's rules are off until seen on a real payload). We read
 * no payment or permission signal for them, so an account that is not blocked
 * is `ready: null` (unknown), never `true`.
 */
async function checkStoredAdAccount(
  input: AccountCheckInput,
): Promise<AdAccountCheck> {
  const account = await adsAttentionReadRepository.findAccountForCheck({
    workspaceId: input.workspaceId,
    network: input.network,
    adAccountKey: input.adAccountId,
  })
  if (!account || account.isTombstoned || account.lifecycle === "deleted") {
    throw adsSyncException("adAccountNotSynced")
  }
  const result = {
    network: input.network,
    adAccountId: input.adAccountId,
    checkedBy: "storedState",
    accountStatus: account.providerStatus,
    connection: null,
  } as const
  if (account.lifecycle === "accessLost") {
    return {
      ...result,
      ready: false,
      blockers: [{ reason: "accessLost", fixUrl: null }],
    }
  }
  const rules = ATTENTION_RULES[input.network]
  const availability = rules.isEnabled
    ? rules.judgeAccountAvailability(account.providerStatus)
    : { state: "unknown" as const }
  return availability.state === "failing"
    ? {
        ...result,
        ready: false,
        blockers: [{ reason: "unavailable", fixUrl: null }],
      }
    : { ...result, ready: null, blockers: [] }
}

/** Whether a new ad can run on the account now, per network (plan §5 PR 2 "Account check"). */
export async function checkAdAccount(
  input: Omit<CheckAdAccountInput, "refresh"> & {
    workspaceId: string
    /** Read Meta now instead of the cached copy (the caller drops a read-only token's `refresh`). */
    forceRefresh: boolean
  },
): Promise<AdAccountCheck> {
  const { channel, integrationId } = input
  if ((channel === undefined) !== (integrationId === undefined)) {
    throw adsAttentionException("adAccountConnectionIncomplete")
  }
  if (!AD_ACCOUNT_ID_PATTERN[input.network].test(input.adAccountId)) {
    throw adsAttentionException("invalidAdAccountId")
  }
  const check = LIVE_ACCOUNT_CHECKS[input.network] ?? checkStoredAdAccount
  return await check({
    workspaceId: input.workspaceId,
    network: input.network,
    adAccountId: input.adAccountId,
    connection: channel && integrationId ? { channel, integrationId } : null,
    forceRefresh: input.forceRefresh,
  })
}
