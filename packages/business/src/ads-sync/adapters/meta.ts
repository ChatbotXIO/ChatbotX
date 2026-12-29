import type { AdvertisingSyncErrorCategory } from "@chatbotx.io/database/partials"
import type {
  InventoryAdRow,
  InventoryAdSetRow,
  InventoryCampaignRow,
  InventoryEntityRow,
} from "@chatbotx.io/database/repositories"
import {
  type AccountAd,
  type AdsBusinessUseCase,
  type AdsProviderErrorCategory,
  type GraphAttemptControl,
  listAccountAdSets,
  listAccountAds,
  listAccountCampaigns,
  type MetaAdSetEntity,
  type MetaCampaignEntity,
  metaCurrencyDecimals,
} from "@chatbotx.io/integration-facebook-ads"
import {
  type ReadScope,
  readThroughCandidates,
} from "../../ads-analytics/ad-performance-report-reads"
import {
  type CandidateReadOutcome,
  createReportRequestScope,
  loadChannelSources,
  type ReportingSourceRef,
  resolveReportingSources,
} from "../../ads-analytics/reporting-sources"
import { type AdmissionRefusal, admitBulkRead } from "../admission"
import {
  type BulkJobClass,
  countInventoryRunOperations,
  fairInventoryDailyBudget,
  PER_WINDOW_BUDGETS,
  perWindowInventoryBudgets,
} from "../cost-model"
import { SYNC_CREDENTIAL_TYPE_BY_NETWORK } from "../credential-scope"
import {
  toDecimalString,
  toMetaAccountStatus,
  toMetaEntityStatus,
} from "../status-map"
import {
  type AccountAccess,
  type AccountsRead,
  type AdsInventoryAdapter,
  type DiscoveredAccount,
  NOT_CONNECTED_READ,
  type ReadFailure,
  RunSupersededError,
  toRefusedReadFailure,
} from "../types"

const toAuthorization = (
  source: ReportingSourceRef,
): { kind: AccountAccess["authorizationKind"]; id: string } => ({
  kind:
    source.kind === "workspace"
      ? "facebookAdsWorkspace"
      : "messagingAdsConnection",
  id: source.id,
})

const UNIX_SECONDS_PATTERN = /^\d{9,}$/

/**
 * An ad set's `start_time` / `end_time`. The Ad Set reference calls them a UNIX
 * timestamp, its examples show ISO text: both are read, nothing else (docs
 * only, not checked on a real account).
 */
export const parseMetaTime = (value: string | null): Date | null => {
  if (!value) {
    return null
  }
  const date = new Date(
    UNIX_SECONDS_PATTERN.test(value) ? Number(value) * 1000 : value,
  )
  return Number.isNaN(date.getTime()) ? null : date
}

type EntityWithBudget = Pick<MetaCampaignEntity, "budget">

function toBudgetColumns(
  entity: EntityWithBudget,
  currency: string | null,
): Pick<
  InventoryEntityRow,
  "dailyBudget" | "lifetimeBudget" | "spendCap" | "budgetCurrency"
> {
  const noBudgetColumns = {
    dailyBudget: null,
    lifetimeBudget: null,
    spendCap: null,
    budgetCurrency: currency,
  }
  if (!(entity.budget && currency)) {
    return noBudgetColumns
  }
  const budgetAmount = toDecimalString(
    entity.budget.amountMinor,
    metaCurrencyDecimals(currency),
  )
  return entity.budget.period === "daily"
    ? { ...noBudgetColumns, dailyBudget: budgetAmount }
    : { ...noBudgetColumns, lifetimeBudget: budgetAmount }
}

type MetaEntityFields = {
  id: string
  name: string | null
  configuredStatus: string | null
  effectiveStatus: string | null
  issues: { code: string | null }[]
}

/** Account-currency minor units as a decimal string; null when the amount or the currency is unknown. */
const toMajorAmount = (
  amountMinor: number | null,
  currency: string | null,
): string | null =>
  amountMinor === null || !currency
    ? null
    : toDecimalString(amountMinor, metaCurrencyDecimals(currency))

/** The `effective_status` values that are a review verdict, kept as Meta words; any other status says nothing about review. */
const META_REVIEW_STATUSES: ReadonlySet<string> = new Set([
  "PENDING_REVIEW",
  "DISAPPROVED",
  "PREAPPROVED",
])

function toEntityRow(
  entity: MetaEntityFields,
  currency: string | null,
  budget: EntityWithBudget | null,
): InventoryEntityRow {
  return {
    key: entity.id,
    name: entity.name,
    configuredStatus: entity.configuredStatus,
    effectiveStatus: entity.effectiveStatus,
    status: toMetaEntityStatus(entity.effectiveStatus, entity.configuredStatus),
    providerStatus: entity.effectiveStatus,
    // Codes only: the summaries and messages are customer-facing text, not stored.
    statusReasons: entity.issues.flatMap((issue) => issue.code ?? []),
    reviewStatus: null,
    ...(budget
      ? toBudgetColumns(budget, currency)
      : {
          dailyBudget: null,
          lifetimeBudget: null,
          spendCap: null,
          budgetCurrency: currency,
        }),
    startAt: null,
    endAt: null,
  }
}

const toCampaignRow = (
  campaign: MetaCampaignEntity,
  currency: string | null,
): InventoryCampaignRow => {
  const entityRow = toEntityRow(campaign, currency, campaign)
  return {
    ...entityRow,
    spendCap: toMajorAmount(campaign.spendCapMinor, currency),
    objective: null,
    bidStrategy: campaign.bidStrategy,
    budgetKey: null,
    isBudgetShared: null,
    budgetReferenceCount: null,
  }
}

const toAdSetRow = (
  adSet: MetaAdSetEntity,
  currency: string | null,
): InventoryAdSetRow => ({
  ...toEntityRow(adSet, currency, adSet),
  campaignKey: adSet.campaignId ?? "",
  startAt: parseMetaTime(adSet.startTime),
  endAt: parseMetaTime(adSet.endTime),
  bidStrategy: adSet.bidStrategy,
  bidAmount: toMajorAmount(adSet.bidAmountMinor, currency),
})

const toAdRow = (ad: AccountAd, currency: string | null): InventoryAdRow => {
  const entityRow = toEntityRow(
    {
      id: ad.id,
      name: ad.name ?? null,
      configuredStatus: ad.status ?? null,
      effectiveStatus: ad.effective_status ?? null,
      issues: ad.issues_info,
    },
    currency,
    null,
  )
  return {
    ...entityRow,
    // Review: Meta's own verdict words, and the reason keys of `ad_review_feedback.global`
    // (keys only, never the customer-facing text).
    reviewStatus: META_REVIEW_STATUSES.has(ad.effective_status ?? "")
      ? (ad.effective_status ?? null)
      : null,
    statusReasons: [
      ...entityRow.statusReasons,
      ...ad.ad_review_feedback.map((feedback) => `adReview:${feedback.policy}`),
    ],
    campaignKey: ad.campaign?.id ?? "",
    adSetKey: ad.adset?.id ?? "",
    creativeKey: null,
    aliasKeys: [],
  }
}

type EdgeRead<T> = { data: T[]; truncated: boolean }
type RefusedRead =
  | { refused: AdmissionRefusal; retryAfterSeconds: number }
  | { refused: "superseded"; retryAfterSeconds: number }
type AdmittedEdgeRead<T> = RefusedRead | { read: EdgeRead<T> }

/**
 * Per-attempt admission for Meta Graph reads: `control.onAttempt` runs before
 * EVERY physical request (the first one, each page, each retry) and refuses by
 * throwing; the client's own retries are off (`retryTransient: false`), so the
 * scheduler, not a hidden loop, decides when to ask again. `refusal()` says
 * why a read stopped.
 */
export function createAttemptControl(input: {
  workspaceId: string
  /** Meta's own limits are per ad account and token we do not see here: our budget is the effective Meta app credential's. */
  credentialId: string
  jobClass: BulkJobClass
  adAccountId: string | null
  heartbeat: () => Promise<void>
}): { control: GraphAttemptControl; refusal: () => RefusedRead | null } {
  let refusal: RefusedRead | null = null
  return {
    refusal: () => refusal,
    control: {
      retryTransient: false,
      onAttempt: async () => {
        try {
          await input.heartbeat()
        } catch (err) {
          if (err instanceof RunSupersededError) {
            refusal = { refused: "superseded", retryAfterSeconds: 0 }
          }
          throw err
        }
        const admission = await admitBulkRead({
          workspaceId: input.workspaceId,
          jobClass: input.jobClass,
          target: {
            network: "meta",
            credentialId: input.credentialId,
            adAccountId: input.adAccountId,
          },
        })
        if (!admission.admitted) {
          refusal = {
            refused: admission.reason,
            retryAfterSeconds: admission.retryAfterSeconds,
          }
          throw new Error("Ads sync attempt refused")
        }
      },
    },
  }
}

/** The Graph sources of an account from the access paths we store: no account-list call is needed. */
export async function listSourceCandidates(
  workspaceId: string,
  access: readonly AccountAccess[],
): Promise<ReportingSourceRef[]> {
  const channelSources = (await loadChannelSources(workspaceId)).map(
    (source) => source.ref,
  )
  return access.flatMap((path): ReportingSourceRef[] => {
    if (path.authorizationKind === "facebookAdsWorkspace") {
      return [{ kind: "workspace", id: path.authorizationId, workspaceId }]
    }
    return channelSources.filter((source) => source.id === path.authorizationId)
  })
}

/**
 * One cursor-paged edge. The Meta throttle gate is asked before each page
 * (`shouldStop`), and every physical attempt is admitted by the bulk budget
 * first. A refusal is "later", never a failure.
 */
export async function readEdge<T>(input: {
  businessUseCase: AdsBusinessUseCase
  heartbeat: () => Promise<void>
  workspaceId: string
  credentialId: string
  jobClass: BulkJobClass
  adAccountId: string
  candidates: ReportingSourceRef[]
  scope: ReturnType<typeof createReportRequestScope>
  list: (args: {
    accessToken: string
    adAccountId: string
    shouldStop: () => Promise<boolean>
    attempts: GraphAttemptControl
  }) => Promise<EdgeRead<T>>
}): Promise<CandidateReadOutcome<AdmittedEdgeRead<T>>> {
  const readScope: ReadScope = {
    workspaceId: input.workspaceId,
    adAccountId: input.adAccountId,
    fingerprint: "ads-sync",
    candidates: input.candidates,
    requestScope: input.scope,
  }
  return await readThroughCandidates(readScope, {
    businessUseCase: input.businessUseCase,
    read: async (accessToken, shouldStop) => {
      const attemptControl = createAttemptControl(input)
      try {
        return {
          read: await input.list({
            accessToken,
            adAccountId: input.adAccountId,
            shouldStop,
            attempts: attemptControl.control,
          }),
        }
      } catch (err) {
        const refusal = attemptControl.refusal()
        if (refusal) {
          return refusal
        }
        throw err
      }
    },
  })
}

/** What a stopped Meta read means for the sync; the permanent ones are never retried by the scheduler as a blip. */
const SYNC_CATEGORY_BY_PROVIDER_ERROR: Record<
  AdsProviderErrorCategory,
  AdvertisingSyncErrorCategory
> = {
  accountThrottled: "throttled",
  appThrottled: "throttled",
  tokenInvalid: "reconnectRequired",
  permissionMissing: "permission",
  dataTooLarge: "tooLarge",
  invalidRequest: "invalidRequest",
  providerUnavailable: "transient",
}

export function toReadFailure(
  outcome: Exclude<CandidateReadOutcome<unknown>, { status: "ok" }>,
): ReadFailure {
  switch (outcome.status) {
    case "noCandidates":
      return { category: "notConnected" }
    case "blocked":
      return { category: "throttled", waitReason: "providerThrottled" }
    case "exhausted":
      return {
        category: outcome.attempts.some(
          (attempt) => attempt.reason !== "permissionMissing",
        )
          ? "reconnectRequired"
          : "permission",
      }
    case "stopped":
      return {
        category: SYNC_CATEGORY_BY_PROVIDER_ERROR[outcome.category],
        ...(outcome.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: outcome.retryAfterSeconds }),
      }
    default:
      return outcome satisfies never
  }
}

/**
 * Sources whose list could not be read now make the listing a failure that is
 * retried (a closed gate: postponed, like an account's pass), even though the
 * lists that did come back are written.
 */
const toPartialFailure = (
  unreadSources: readonly { isBlocked: boolean }[],
): Pick<AccountsRead, "partialFailure"> => {
  if (unreadSources.length === 0) {
    return {}
  }
  return {
    partialFailure: unreadSources.every((source) => source.isBlocked)
      ? { category: "throttled", waitReason: "providerThrottled" }
      : { category: "transient" },
  }
}

export const metaInventoryAdapter: AdsInventoryAdapter = {
  network: "meta",
  // Meta Ads connects through the Messenger app (`start-ads-connect.ts`).
  credentialType: SYNC_CREDENTIAL_TYPE_BY_NETWORK.meta,
  runOperations: countInventoryRunOperations("meta"),
  inventoryDailyBudget: (_workspaceId, activeWorkspaceCount) =>
    Promise.resolve(
      fairInventoryDailyBudget({
        ...perWindowInventoryBudgets(PER_WINDOW_BUDGETS.meta),
        activeWorkspaceCount,
      }),
    ),

  async readAccounts({ workspaceId, credentialId, jobClass, heartbeat }) {
    // Every physical attempt of the account lists is admitted one by one (a
    // cached list costs nothing: no request is sent).
    const attemptControl = createAttemptControl({
      workspaceId,
      credentialId,
      jobClass,
      adAccountId: null,
      heartbeat,
    })
    const resolvedSources = await resolveReportingSources(workspaceId, {
      includeUnselected: true,
      attempts: attemptControl.control,
      fresh: true,
    })
    const refusal = attemptControl.refusal()
    if (refusal?.refused === "superseded") {
      throw new RunSupersededError()
    }
    if (refusal) {
      return {
        ...NOT_CONNECTED_READ,
        failure: toRefusedReadFailure({
          reason: refusal.refused,
          retryAfterSeconds: refusal.retryAfterSeconds,
        }),
      }
    }
    if (resolvedSources.sources.length === 0) {
      return NOT_CONNECTED_READ
    }
    const selectedAccountIds = resolvedSources.selectedAccountIds
    const accounts: DiscoveredAccount[] = resolvedSources.accounts.map(
      (account) => ({
        accountKey: account.id,
        name: account.name,
        currency: account.currency,
        timezone: account.timezone,
        status: toMetaAccountStatus(account.providerStatus),
        providerStatus: String(account.providerStatus),
        selected:
          selectedAccountIds === null || selectedAccountIds.has(account.id),
        access: resolvedSources.listedSourcesFor(account.id).map((source) => {
          const authorization = toAuthorization(source)
          return {
            authorizationKind: authorization.kind,
            authorizationId: authorization.id,
            loginCustomerId: null,
          }
        }),
      }),
    )
    return {
      accounts,
      isComplete:
        resolvedSources.accountsComplete &&
        resolvedSources.unusableSources.length === 0,
      verifiedAuthorizations:
        resolvedSources.verifiedSources.map(toAuthorization),
      lostAuthorizations: resolvedSources.unusableSources.map(toAuthorization),
      failure: null,
      ...toPartialFailure(resolvedSources.unreadSources),
    }
  },

  async readInventory({
    workspaceId,
    credentialId,
    accountKey,
    currency,
    jobClass,
    access,
    heartbeat,
  }) {
    const candidates = await listSourceCandidates(workspaceId, access)
    const scope = createReportRequestScope()
    const edgeReadInput = {
      businessUseCase: "ads_management" as const,
      heartbeat,
      workspaceId,
      credentialId,
      jobClass,
      adAccountId: accountKey,
      candidates,
      scope,
    }
    const campaigns = await readEdge({
      ...edgeReadInput,
      list: listAccountCampaigns,
    })
    const adSets = await readEdge({ ...edgeReadInput, list: listAccountAdSets })
    const ads = await readEdge({ ...edgeReadInput, list: listAccountAds })
    for (const edge of [campaigns, adSets, ads]) {
      if (edge.status !== "ok") {
        return { outcome: "failed", failure: toReadFailure(edge) }
      }
      if ("refused" in edge.value) {
        if (edge.value.refused === "superseded") {
          return { outcome: "superseded" }
        }
        return {
          outcome: "failed",
          failure: toRefusedReadFailure({
            reason: edge.value.refused,
            retryAfterSeconds: edge.value.retryAfterSeconds,
          }),
        }
      }
    }
    if (
      campaigns.status !== "ok" ||
      adSets.status !== "ok" ||
      ads.status !== "ok" ||
      "refused" in campaigns.value ||
      "refused" in adSets.value ||
      "refused" in ads.value
    ) {
      return { outcome: "failed", failure: { category: "unknown" } }
    }
    const [campaignRead, adSetRead, adRead] = [
      campaigns.value.read,
      adSets.value.read,
      ads.value.read,
    ]
    const isTruncated =
      campaignRead.truncated || adSetRead.truncated || adRead.truncated
    return {
      outcome: isTruncated ? "partial" : "complete",
      campaigns: campaignRead.data.map((entity) =>
        toCampaignRow(entity, currency),
      ),
      adSets: adSetRead.data.map((entity) => toAdSetRow(entity, currency)),
      ads: adRead.data.map((entity) => toAdRow(entity, currency)),
      // A campaign's own start and stop are read-only merges of its ad sets' (Ad Campaign Group reference).
      unreadFields: { campaign: ["startAt", "endAt"], adSet: [] },
    }
  },
}
