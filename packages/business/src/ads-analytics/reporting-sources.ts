import type { MessagingAdChannel } from "@chatbotx.io/database/partials"
import { isMalformedEncryptedData } from "@chatbotx.io/encryption"
import {
  type AdsBusinessUseCase,
  type AdsProviderErrorCategory,
  classifyAdsProviderError,
  type FacebookAdsAuthValue,
  type GraphAttemptControl,
  GraphReadStoppedError,
  listReportingAdAccounts,
  type ReportingAdAccount,
} from "@chatbotx.io/integration-facebook-ads"
import { mapWithConcurrency } from "@chatbotx.io/utils"
import {
  adsEligibleChannelTypes,
  formatWhatsappIntegrationLabel,
} from "@chatbotx.io/utils/channel"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { ZodError } from "zod"
import { adsSettingsService } from "../ads-settings/service"
import { decryptFacebookAdsAuth } from "../integration-facebook-ads/connection-handle"
import {
  buildFacebookAdsContext,
  type FacebookAdsContext,
  withTokenInvalidation,
} from "../integration-facebook-ads/graph-reads"
import { integrationFacebookAdsService } from "../integration-facebook-ads/service"
import { logger } from "../logger"
import {
  buildMessagingAdsContext,
  MessagingAdsReconnectRequiredException,
} from "../messaging-ads-connection/context"
import { messagingAdsConnectionService } from "../messaging-ads-connection/service"
import { getOrRevalidate, SwrBlockedError } from "../swr-cache"
import { ACCOUNT_STATUS_BY_PROVIDER_CODE } from "./account-status"
import type {
  ReportingSourceHealth,
  ReportingSourceSummary,
} from "./ad-performance-report-schema"
import { connectionIntegrationId } from "./channel-ad-accounts"
import type { ReportingAccountStatus } from "./reporting-schema"
import {
  type AdsThrottleGate,
  findAdsThrottleGate,
  openAdsThrottleGate,
} from "./throttle-gate"

// Same bound as `resolveChannelAdAccountSources`: per-token Graph limits.
const SOURCE_ACCOUNTS_FETCH_CONCURRENCY = 5
// Account identity changes rarely; a source's list is re-read in the
// background after 5 minutes and dropped from Redis after an hour.
const SOURCE_ACCOUNTS_TTL_SECONDS = 60 * 60
const SOURCE_ACCOUNTS_STALE_AFTER_SECONDS = 5 * 60

/** How to reach one credential: enough to build its Graph context and to identify it in a failover. */
export type ReportingSourceRef =
  | { kind: "workspace"; id: string; workspaceId: string }
  | {
      kind: "channel"
      id: string
      workspaceId: string
      channel: MessagingAdChannel
      integrationId: string
    }

export type ReportingAccount = {
  id: string
  name: string | null
  currency: string
  timezone: string
  accountStatus: ReportingAccountStatus
  /** Meta's raw `account_status` code. */
  providerStatus: number
}

export type ReportingSources = {
  /** The accounts the Ads menu works with: the workspace's selection applied (`includeUnselected` lifts it). */
  accounts: ReportingAccount[]
  /** The workspace's chosen Meta ad account ids; null is every account. */
  selectedAccountIds: ReadonlySet<string> | null
  /** False when a healthy source's list failed or was cut at the row bound: an account may be missing. */
  accountsComplete: boolean
  sources: ReportingSourceSummary[]
  /** Changes whenever a source is connected, reconnected, invalidated or removed. */
  sourcesFingerprint: string
  /**
   * Sources to read `adAccountId` through, in read order, each at most once:
   * the ones that listed it, then every other healthy source (a truncated or
   * failed list never hides an account that is explicitly requested).
   */
  candidatesFor: (adAccountId: string) => ReportingSourceRef[]
  /** Only the sources whose own list named `adAccountId` (the access paths the inventory stores). */
  listedSourcesFor: (adAccountId: string) => ReportingSourceRef[]
  /** Sources whose account list was read to its end: an account they no longer list is gone from them. */
  verifiedSources: ReportingSourceRef[]
  /** Sources that need a reconnect: accounts only they could see are unreachable, never deleted. */
  unusableSources: ReportingSourceRef[]
  /**
   * Healthy sources whose list could not be read now (`temporarilyUnavailable`):
   * `isBlocked` when a throttle gate held it (Meta was not called), else the call failed.
   */
  unreadSources: { ref: ReportingSourceRef; isBlocked: boolean }[]
}

type LabelFields = {
  name?: string | null
  username?: string | null
  displayPhoneNumber?: string | null
}

const LABEL_OF_CHANNEL: Record<
  MessagingAdChannel,
  (fields: LabelFields) => string | null
> = {
  messenger: (fields) => fields.name ?? null,
  instagram: (fields) => fields.username || fields.name || null,
  whatsapp: (fields) =>
    fields.name
      ? formatWhatsappIntegrationLabel({
          name: fields.name,
          displayPhoneNumber: fields.displayPhoneNumber ?? null,
        })
      : fields.displayPhoneNumber || null,
}

/** What a channel integration is called in the Ads section: one rule for every connection kind. */
export const channelIntegrationLabel = (
  channel: MessagingAdChannel,
  fields: LabelFields | null | undefined,
): string | null => LABEL_OF_CHANNEL[channel](fields ?? {})

type StoredSource = {
  ref: ReportingSourceRef
  label: string | null
  status: string
  auth: unknown
}

type ResolvedSource = StoredSource & {
  authHash: string
  health: ReportingSourceHealth
}

const compareIds = (a: string, b: string): number =>
  a.length === b.length ? a.localeCompare(b) : a.length - b.length

/** Workspace connection first, then channel connections by channel then connection id. */
function compareReadOrder(a: StoredSource, b: StoredSource): number {
  if (a.ref.kind !== b.ref.kind) {
    return a.ref.kind === "workspace" ? -1 : 1
  }
  if (a.ref.kind === "channel" && b.ref.kind === "channel") {
    return (
      a.ref.channel.localeCompare(b.ref.channel) ||
      compareIds(a.ref.id, b.ref.id)
    )
  }
  return 0
}

/** The workspace's Ads-wide connection, or null. */
export async function loadWorkspaceSource(
  workspaceId: string,
): Promise<StoredSource | null> {
  const row = await integrationFacebookAdsService.findByWorkspaceId(workspaceId)
  return row
    ? {
        ref: { kind: "workspace", id: row.id, workspaceId },
        label: null,
        status: row.status,
        auth: row.auth,
      }
    : null
}

/** Every channel connection of the workspace, invalid ones included: one query. */
export async function loadChannelSources(
  workspaceId: string,
): Promise<StoredSource[]> {
  const connectionRows =
    await messagingAdsConnectionService.listForWorkspaceWithLabels(workspaceId)
  return connectionRows.flatMap((row): StoredSource[] => {
    const integrationId = connectionIntegrationId(row)
    // The column is a plain string in the model; the DB CHECK keeps it to the eligible channels.
    const channel = adsEligibleChannelTypes.safeParse(row.channel)
    return integrationId && channel.success
      ? [
          {
            ref: {
              kind: "channel",
              id: row.id,
              workspaceId,
              channel: channel.data,
              integrationId,
            },
            // The DB CHECK sets exactly one channel integration per row.
            label: channelIntegrationLabel(
              channel.data,
              row.integrationWhatsapp ??
                row.integrationMessenger ??
                row.integrationInstagram,
            ),
            status: row.status,
            auth: row.auth,
          },
        ]
      : []
  })
}

async function loadStoredSources(workspaceId: string): Promise<StoredSource[]> {
  const [workspaceSource, channelSources] = await Promise.all([
    loadWorkspaceSource(workspaceId),
    loadChannelSources(workspaceId),
  ])
  return [
    ...(workspaceSource ? [workspaceSource] : []),
    ...channelSources,
  ].sort(compareReadOrder)
}

/** The stored-health rule every Meta connection state uses: `reconnectRequired` for an invalid row, an undecryptable blob or a token past its stored expiry (none of those is ever sent to Graph), else `connected`. */
export async function storedHealth(
  source: StoredSource,
  now: number,
): Promise<"connected" | "reconnectRequired"> {
  return (await storedAuthorizationState(source, now)).status
}

/**
 * A stored source's state from what we hold, no Graph call: reconnect
 * required when the row is not active, its authorization cannot be decoded or
 * has expired; else connected, with when it expires (null = no expiry).
 */
export async function storedAuthorizationState(
  source: StoredSource,
  now: number,
): Promise<{
  status: "connected" | "reconnectRequired"
  expiresAt: Date | null
}> {
  if (source.status !== "active") {
    return { status: "reconnectRequired", expiresAt: null }
  }
  let auth: FacebookAdsAuthValue
  try {
    auth = await decryptFacebookAdsAuth(source.auth)
  } catch (err) {
    logger.warn(
      { err, sourceId: source.ref.id },
      "Ads reporting source auth could not be decoded",
    )
    return { status: "reconnectRequired", expiresAt: null }
  }
  const expiresAt = auth.expiresAt ? Date.parse(auth.expiresAt) : Number.NaN
  if (expiresAt <= now) {
    return { status: "reconnectRequired", expiresAt: null }
  }
  return {
    status: "connected",
    expiresAt: Number.isNaN(expiresAt) ? null : new Date(expiresAt),
  }
}

async function buildSourceContext(
  ref: ReportingSourceRef,
): Promise<FacebookAdsContext> {
  if (ref.kind === "channel") {
    return await buildMessagingAdsContext({
      workspaceId: ref.workspaceId,
      channel: ref.channel,
      integrationId: ref.integrationId,
    })
  }
  const ctx = await buildFacebookAdsContext(ref.workspaceId)
  // Unlike the channel builder, this one does not check the row's status; an
  // invalid source must never be called.
  if (ctx.integrationDetail.status !== "active") {
    throw new MessagingAdsReconnectRequiredException()
  }
  return ctx
}

type SourceAccountList = { data: ReportingAdAccount[]; truncated: boolean }

/** One source's ad accounts, through the SWR cache keyed by (source, auth hash): a reconnect changes the hash, so a new token never reads the old token's list. */
async function listSourceAccounts(
  source: ResolvedSource,
  options: { attempts?: GraphAttemptControl; fresh?: boolean } = {},
): Promise<SourceAccountList> {
  const target = { kind: "source", sourceId: source.ref.id } as const
  const throttle = { target }
  const fetchAccountList = async (): Promise<SourceAccountList> => {
    const ctx = await buildSourceContext(source.ref)
    try {
      return await withTokenInvalidation(ctx, () =>
        listReportingAdAccounts(ctx.auth.accessToken, {
          shouldStop: async () =>
            (await findAdsThrottleGate(throttle)) !== null,
          ...(options.attempts ? { attempts: options.attempts } : {}),
        }),
      )
    } catch (error) {
      // A gate opened mid-read (by another source or the app): the same
      // outcome as a gate found before the call, and nothing is cached.
      if (error instanceof GraphReadStoppedError) {
        throw new SwrBlockedError(source.ref.id)
      }
      await openAdsThrottleGate({ ...throttle, error })
      throw error
    }
  }
  if (options.fresh) {
    // Sync decides on what Meta says now: a cached or stale list never stands in for it.
    if ((await findAdsThrottleGate(throttle)) !== null) {
      throw new SwrBlockedError(source.ref.id)
    }
    return await fetchAccountList()
  }
  return await getOrRevalidate<SourceAccountList>({
    key: `ads:source-accounts:${source.ref.workspaceId}:${source.ref.kind}:${source.ref.id}:${source.authHash}`,
    ttlSeconds: SOURCE_ACCOUNTS_TTL_SECONDS,
    staleAfterSeconds: SOURCE_ACCOUNTS_STALE_AFTER_SECONDS,
    isBlocked: async () => (await findAdsThrottleGate(throttle)) !== null,
    fetch: fetchAccountList,
  })
}

type ListOutcome =
  | { health: "connected"; list: SourceAccountList }
  | {
      health: Exclude<ReportingSourceHealth, "connected">
      list: null
      /** A throttle gate held the list (`temporarilyUnavailable` only). */
      isBlocked?: true
    }

/** A source that is not connected is never called: its stored health is its outcome. */
async function listOutcome(
  source: ResolvedSource,
  options: { attempts?: GraphAttemptControl; fresh?: boolean },
): Promise<ListOutcome> {
  if (source.health !== "connected") {
    return { health: source.health, list: null }
  }
  try {
    return {
      health: "connected",
      list: await listSourceAccounts(source, options),
    }
  } catch (err) {
    logger.warn(
      { err, sourceId: source.ref.id, workspaceId: source.ref.workspaceId },
      "Failed to list ad accounts for an Ads reporting source",
    )
    const needsReconnect =
      err instanceof MessagingAdsReconnectRequiredException ||
      classifyAdsProviderError(err).category === "tokenInvalid"
    if (needsReconnect) {
      return { health: "reconnectRequired", list: null }
    }
    return {
      health: "temporarilyUnavailable",
      list: null,
      ...(err instanceof SwrBlockedError ? { isBlocked: true as const } : {}),
    }
  }
}

function toAccount(account: ReportingAdAccount): ReportingAccount {
  return {
    id: account.id,
    name: account.name ?? null,
    currency: account.currency,
    timezone: account.timezone_name,
    accountStatus:
      ACCOUNT_STATUS_BY_PROVIDER_CODE[account.account_status] ?? "other",
    providerStatus: account.account_status,
  }
}

const toSummary = (source: ResolvedSource): ReportingSourceSummary =>
  source.ref.kind === "workspace"
    ? { kind: "workspace", label: source.label, health: source.health }
    : {
        kind: "channel",
        channel: source.ref.channel,
        integrationId: source.ref.integrationId,
        label: source.label,
        health: source.health,
      }

const fingerprintOf = (sources: ResolvedSource[]): Promise<string> =>
  sha256Hex(
    sources
      .map(
        (source) =>
          `${source.ref.kind}:${source.ref.id}:${source.status}:${source.authHash}`,
      )
      .join("|"),
  )

/**
 * Every credential the workspace holds for Meta Ads reporting: the workspace
 * connection (one query) and every channel connection with its label (one
 * joined query). Invalid and expired ones are reported but never called; each
 * healthy one lists its ad accounts (cached per source and auth hash, at most 5
 * Graph calls at once) and the accounts are deduplicated keeping provenance.
 */
export async function resolveReportingSources(
  workspaceId: string,
  options: {
    now?: number
    includeUnselected?: boolean
    /** Bulk sync: every physical Graph attempt of the account lists is announced (and may be refused) first. */
    attempts?: GraphAttemptControl
    /** Read every list from Meta now (no cache, no stale copy): what the inventory sync decides on. */
    fresh?: boolean
  } = {},
): Promise<ReportingSources> {
  const now = options.now ?? Date.now()
  const [stored, selection] = await Promise.all([
    loadStoredSources(workspaceId),
    adsSettingsService.getAdAccountSelection(workspaceId),
  ])
  const selectedAccountIds = selection.meta ? new Set(selection.meta) : null
  const resolved: ResolvedSource[] = await Promise.all(
    stored.map(async (source) => ({
      ...source,
      authHash: await sha256Hex(JSON.stringify(source.auth)),
      health: await storedHealth(source, now),
    })),
  )

  const settled = await mapWithConcurrency(
    resolved,
    SOURCE_ACCOUNTS_FETCH_CONCURRENCY,
    (source) => listOutcome(source, options),
  )

  const sources: ResolvedSource[] = []
  const accountsById = new Map<string, ReportingAccount>()
  const listedBy = new Map<string, ReportingSourceRef[]>()
  let accountsComplete = true
  const verifiedSources: ReportingSourceRef[] = []
  const unreadSources: ReportingSources["unreadSources"] = []
  resolved.forEach((source, index) => {
    const result = settled[index]
    const outcome: ListOutcome =
      result?.status === "fulfilled"
        ? result.value
        : { health: "temporarilyUnavailable", list: null }
    sources.push({ ...source, health: outcome.health })
    if (!outcome.list) {
      accountsComplete &&= outcome.health === "reconnectRequired"
      if (outcome.health === "temporarilyUnavailable") {
        unreadSources.push({
          ref: source.ref,
          isBlocked: outcome.isBlocked === true,
        })
      }
      return
    }
    accountsComplete &&= !outcome.list.truncated
    if (!outcome.list.truncated) {
      verifiedSources.push(source.ref)
    }
    for (const account of outcome.list.data) {
      if (!accountsById.has(account.id)) {
        accountsById.set(account.id, toAccount(account))
      }
      listedBy.set(account.id, [
        ...(listedBy.get(account.id) ?? []),
        source.ref,
      ])
    }
  })

  const usable = sources
    .filter((source) => source.health !== "reconnectRequired")
    .map((source) => source.ref)

  const unusableSources = sources
    .filter((source) => source.health === "reconnectRequired")
    .map((source) => source.ref)
  const listed = [...accountsById.values()]
  return {
    accounts:
      selectedAccountIds && !options.includeUnselected
        ? listed.filter((account) => selectedAccountIds.has(account.id))
        : listed,
    selectedAccountIds,
    accountsComplete,
    sources: sources.map(toSummary),
    sourcesFingerprint: await fingerprintOf(sources),
    listedSourcesFor: (adAccountId) => listedBy.get(adAccountId) ?? [],
    verifiedSources,
    unusableSources,
    unreadSources,
    candidatesFor: (adAccountId) => {
      const first = listedBy.get(adAccountId) ?? []
      const firstIds = new Set(first.map((ref) => ref.id))
      return [...first, ...usable.filter((ref) => !firstIds.has(ref.id))]
    },
  }
}

type FailoverAction = "invalidateSource" | "skipAccount"

// Only these two categories move on to the next source: everything else is
// either shared across tokens (throttle: limits are per ad account and use
// case) or not a reason to burn every token (provider outage, bad request).
const FAILOVER_ACTION_BY_CATEGORY: Partial<
  Record<AdsProviderErrorCategory, FailoverAction>
> = {
  tokenInvalid: "invalidateSource",
  permissionMissing: "skipAccount",
}

type CandidateAttempt = {
  source: ReportingSourceRef
  reason: "tokenInvalid" | "permissionMissing" | "sourceUnusable"
}

export type CandidateReadOutcome<T> =
  | { status: "ok"; value: T; source: ReportingSourceRef }
  | { status: "noCandidates" }
  /** Every candidate failed over (now or earlier in the request): the account is unreachable. A reconnect-type reason means "ask for a reconnect", not "not found". */
  | { status: "exhausted"; attempts: CandidateAttempt[] }
  /** A throttle gate is set: serve stale data or report unavailable; Meta was not called. */
  | { status: "blocked"; gate: AdsThrottleGate }
  /** A failure that must not cascade through the other tokens (throttle, provider outage, invalid request). */
  | {
      status: "stopped"
      category: AdsProviderErrorCategory
      retryAfterSeconds?: number
      error: unknown
    }

/**
 * Request-scoped memory shared by every read of one report: what already failed
 * over (a source whose token died or that cannot be used is skipped for every
 * account, one that cannot see an account for that account only), and each
 * source's built context so the row is read and decrypted once per request.
 */
export type ReportRequestScope = {
  unavailable: Map<string, CandidateAttempt["reason"]>
  contexts: Map<string, Promise<FacebookAdsContext>>
}

export const createReportRequestScope = (): ReportRequestScope => ({
  unavailable: new Map(),
  contexts: new Map(),
})

const deadSourceKey = (source: ReportingSourceRef): string =>
  `source:${source.id}`
const accountSourceKey = (
  source: ReportingSourceRef,
  adAccountId: string,
): string => `account:${adAccountId}:${source.id}`

/** The row is invalid or its stored auth can never be decrypted or parsed: a reconnect fixes it, a retry does not. */
const isUnusableSourceError = (err: unknown): boolean =>
  err instanceof MessagingAdsReconnectRequiredException ||
  err instanceof ZodError ||
  isMalformedEncryptedData(err)

function contextOf(
  scope: ReportRequestScope,
  source: ReportingSourceRef,
): Promise<FacebookAdsContext> {
  const existing = scope.contexts.get(source.id)
  if (existing) {
    return existing
  }
  const built = buildSourceContext(source)
  scope.contexts.set(source.id, built)
  return built
}

/**
 * Runs `read` for one ad account through its candidate sources in order, each
 * at most once, after checking the throttle gate before every Meta call. A dead
 * token (190) invalidates THAT source (conditionally, on the auth snapshot its
 * context was built from) and moves on; a source that cannot see the account
 * (permission) moves on without touching its token; any other failure stops the
 * cascade, and a throttle answer opens its gate first. Candidates that failed
 * over earlier in the request are reported in `attempts` with their reason.
 */
export async function readAccountThroughCandidates<T>(input: {
  adAccountId: string
  candidates: ReportingSourceRef[]
  /** The bucket this read counts against; a throttle answer names its own when it can. */
  businessUseCase: AdsBusinessUseCase
  scope: ReportRequestScope
  /** `shouldStop` checks the throttle gate; pass it to the reader so a multi-request read stops when a gate opens mid-read. */
  read: (
    ctx: FacebookAdsContext,
    shouldStop: () => Promise<boolean>,
  ) => Promise<T>
}): Promise<CandidateReadOutcome<T>> {
  if (input.candidates.length === 0) {
    return { status: "noCandidates" }
  }
  const target = {
    kind: "account",
    adAccountId: input.adAccountId,
    businessUseCase: input.businessUseCase,
  } as const
  const { unavailable } = input.scope
  const attempts: CandidateAttempt[] = []
  for (const source of input.candidates) {
    const earlier =
      unavailable.get(deadSourceKey(source)) ??
      unavailable.get(accountSourceKey(source, input.adAccountId))
    if (earlier) {
      attempts.push({ source, reason: earlier })
      continue
    }

    const gate = await findAdsThrottleGate({ target })
    if (gate) {
      return { status: "blocked", gate }
    }

    let ctx: FacebookAdsContext
    try {
      ctx = await contextOf(input.scope, source)
    } catch (err) {
      if (!isUnusableSourceError(err)) {
        // A transient DB/Redis failure says nothing about the source: forget
        // the failed build so a later read retries, and do not cascade.
        input.scope.contexts.delete(source.id)
        return {
          status: "stopped",
          category: "providerUnavailable",
          error: err,
        }
      }
      // Went invalid or undecryptable since the sources were resolved.
      logger.warn({ err, sourceId: source.id }, "Ads reporting source unusable")
      unavailable.set(deadSourceKey(source), "sourceUnusable")
      attempts.push({ source, reason: "sourceUnusable" })
      continue
    }

    let stoppedGate: AdsThrottleGate | null = null
    const shouldStop = async (): Promise<boolean> => {
      stoppedGate = await findAdsThrottleGate({ target })
      return stoppedGate !== null
    }
    try {
      const value = await withTokenInvalidation(ctx, () =>
        input.read(ctx, shouldStop),
      )
      return { status: "ok", value, source }
    } catch (error) {
      if (error instanceof GraphReadStoppedError && stoppedGate) {
        return { status: "blocked", gate: stoppedGate }
      }
      const { category, retryAfterSeconds } = classifyAdsProviderError(error)
      const action = FAILOVER_ACTION_BY_CATEGORY[category]
      if (action === "invalidateSource") {
        unavailable.set(deadSourceKey(source), "tokenInvalid")
        attempts.push({ source, reason: "tokenInvalid" })
      } else if (action === "skipAccount") {
        unavailable.set(
          accountSourceKey(source, input.adAccountId),
          "permissionMissing",
        )
        attempts.push({ source, reason: "permissionMissing" })
      } else {
        await openAdsThrottleGate({ target, error })
        return {
          status: "stopped",
          category,
          ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
          error,
        }
      }
    }
  }
  return { status: "exhausted", attempts }
}
