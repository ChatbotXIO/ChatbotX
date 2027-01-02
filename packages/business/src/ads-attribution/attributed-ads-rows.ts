import {
  type ContactActivityAdProvider,
  MAX_CLICKED_AD_KEYS,
} from "@chatbotx.io/database/partials"
import type {
  AdKeyAlias,
  AttributedConversationGroup,
  AttributedOrderGroup,
  AttributedPhoneRow,
  AttributedRowIdentity,
  AttributedRowKey,
  ParentsOfAd,
} from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import {
  sumNetworkMetrics,
  sumReported,
} from "../ads-analytics/ad-performance-report-rows"
import type {
  ConversionMetrics,
  NetworkMetrics,
} from "../ads-analytics/ad-performance-report-schema"
import type { GoogleNetworkRow } from "../ads-analytics/google-network-adapter"
import type { AdsNetworkRow } from "../ads-analytics/network-adapter"
import {
  type TiktokNetworkRow,
  tiktokStatusOf,
} from "../ads-analytics/tiktok-network-rows"
import type { NetworkData } from "./attributed-ads-network"
import type {
  AttributedAdsLevel,
  AttributedAdsRow,
  AttributedAdsSortKey,
  AttributedStatusFilter,
  ParsedAdsAttributedAdsInput,
  ReadyAdsAttributedAds,
} from "./attributed-ads-schema"
import { isTrackingLinkNetwork } from "./attributed-ads-tracking-links"
import { googleAdKeyParts } from "./fact-payload"
import {
  addRevenue,
  NOT_COUNTED_ORDER_COUNTS,
  type OrderCounts,
  orderCountMetricsOf,
  sumOrderCounts,
  toUnits,
} from "./time-report-orders"

type NetworkDataValue = NonNullable<AttributedAdsRow["networkData"]>
type EntityStatus = NonNullable<AttributedAdsRow["entityStatus"]>
type StatusGroup = "on" | "off" | "deleted"

/** A row with none of the networks' own extra columns (Meta, tracking links). */
const NO_CONVERSION_METRICS: ConversionMetrics = {
  conversions: null,
  conversionsValue: null,
  allConversions: null,
  tiktokDirectMessageConversations: null,
  tiktokMessagingAppConversations: null,
}

/** A network's row of the report's level: Meta's, or Google's or TikTok's with their notes. */
type NetworkRow = AdsNetworkRow | GoogleNetworkRow | TiktokNetworkRow

const networkRowsOf = (network: NetworkData): NetworkRow[] => [
  ...network.metaRows,
  ...network.googleRows,
  ...network.tiktokRows,
  ...network.trackingLinkRows,
]

/**
 * The clicked ids that name another ad: an Upgraded Smart+ creative's
 * `ad_id` names its ad (`ad_id_v2`), so all of an ad's creatives are one row
 * (quang-cao-8). Facts keep the id the click carried; the report maps it.
 */
export const adKeyAliasesOf = (network: NetworkData): AdKeyAlias[] => {
  // One mapping per clicked id, the first ad wins: the SQL join and
  // `withAliasedAdKeys` then read the same one, and a click is never counted twice.
  const byClickedId = new Map<string, AdKeyAlias>()
  for (const ref of network.tiktokAdRefs) {
    for (const id of ref.clickedIds) {
      const key = adMapKey("tiktok", id)
      if (id !== ref.id && !byClickedId.has(key)) {
        byClickedId.set(key, {
          network: "tiktok",
          adKey: id,
          canonical: ref.id,
        })
      }
    }
  }
  return [...byClickedId.values()]
}

/** Our fact groups with each clicked id mapped to the ad it names (`adKeyAliasesOf`). */
export function withAliasedAdKeys<T extends AttributedRowIdentity>(
  groups: readonly T[],
  aliases: readonly AdKeyAlias[],
): T[] {
  if (aliases.length === 0) {
    return [...groups]
  }
  const canonical = new Map(
    aliases.map((alias) => [
      adMapKey(alias.network, alias.adKey),
      alias.canonical,
    ]),
  )
  return groups.map((group) => {
    const mapped =
      group.adKey === null
        ? undefined
        : canonical.get(adMapKey(group.network, group.adKey))
    return mapped === undefined ? group : { ...group, adKey: mapped }
  })
}

/**
 * Per canonical ad (`adMapKey`), the stored click keys it was built from: its
 * own key plus every aliased id, so the "contacts who clicked this ad"
 * drill-down finds the clicks that carry the creative ids.
 */
export const clickedAdKeysByAd = (
  aliases: readonly AdKeyAlias[],
): Map<string, string[]> => {
  const keys = new Map<string, string[]>()
  for (const alias of aliases) {
    const key = adMapKey(alias.network, alias.canonical)
    const found = keys.get(key)
    if (found) {
      found.push(alias.adKey)
    } else {
      keys.set(key, [alias.canonical, alias.adKey])
    }
  }
  return keys
}

/** A tracking link with no cost entered for the range: its spend is unknown, never 0. */
const isCostlessTrackingRow = (row: NetworkRow): boolean =>
  isTrackingLinkNetwork(row.network) && !row.hadDelivery

/** A report row while it is assembled from the network's rows and our fact groups. */
export type RowDraft = AttributedRowKey & {
  key: string
  /** The row's campaign and ad set as shown (for an ad: those of the ad). */
  shownCampaignId: string | null
  shownAdSetId: string | null
  name: string | null
  campaignName: string | null
  adSetName: string | null
  adAccountId: string | null
  /** `level: ad`, Meta: the ad's creative (from the ad snapshot); null elsewhere. */
  creativeId: string | null
  creativeName: string | null
  unnamedAd: AttributedAdsRow["unnamedAd"]
  /** Listed when the report is narrowed: some fact of the range is credited to it, or it runs from the selected Page (`scopedAds`). */
  isInScope: boolean
  conversations: number
  phones: number
  orders: OrderCounts
  revenue: Map<string, bigint>
  /** The row's own state on its network, kept whether or not `networkData` is there. */
  entityStatus: EntityStatus | null
  networkData: NetworkDataValue | null
}

const UNKNOWN_PARENT_MARK = ":"

/** The id a row of `level` is keyed by. */
const idAtLevel = (
  identity: AttributedRowKey,
  level: AttributedAdsLevel,
): string | null => {
  switch (level) {
    case "ad":
      return identity.adKey
    case "adSet":
      return identity.adSetId
    case "campaign":
      return identity.campaignId
    default:
      return level satisfies never
  }
}

/**
 * The row key: `<network>:<id at the level>`; an `Ad unknown` (or `Ad set
 * unknown`) row is `<network>::<campaign id>`, and `<network>:` with no
 * campaign either. Real ids are never empty and never start with a colon.
 */
const rowKeyOf = (
  identity: AttributedRowKey,
  level: AttributedAdsLevel,
): string => {
  const network = identity.network ?? ""
  const id = idAtLevel(identity, level)
  if (id !== null || level === "campaign" || identity.campaignId === null) {
    return `${network}:${id ?? ""}`
  }
  return `${network}:${UNKNOWN_PARENT_MARK}${identity.campaignId}`
}

const adMapKey = (network: string | null, adKey: string): string =>
  `${network ?? ""}:${adKey}`

/** A network row is listed when it delivered in the range or is not archived or deleted (as on the old Ads page). */
const isListedRow = (
  row: Pick<NetworkRow, "hadDelivery" | "status">,
): boolean =>
  row.hadDelivery || (row.status !== "deleted" && row.status !== "archived")

/**
 * The parents of every ad with facts or a network row, as Zernio does: the
 * network's current campaign and ad set, else what the facts stored. Meta:
 * the ad snapshot's current campaign and ad set, else the smallest campaign
 * its facts in range stored (no ad set). Google: an ad never leaves its ad
 * group (the first part of its `adKey`), and an ad group never leaves its
 * campaign, which comes from Google's rows of the level when they name it,
 * else from the facts. One campaign and ad set per ad, used by every level,
 * the `campaignId` / `adSetId` filters and the phone recounts, so a parent
 * row always equals its ads.
 */
export function parentsOfAdsOf(
  network: NetworkData,
  facts: readonly AttributedRowIdentity[],
): ParentsOfAd[] {
  const parents = new Map<string, ParentsOfAd>()
  for (const ad of network.metaAds) {
    if (ad.campaignId) {
      parents.set(adMapKey("meta", ad.adId), {
        network: "meta",
        adKey: ad.adId,
        campaignId: ad.campaignId,
        adSetId: ad.adSetId,
      })
    }
  }
  const campaignOfGoogleAdGroup = new Map<string, string>()
  for (const row of [...network.googleRows, ...network.googleAds]) {
    if (row.adSetId === null || row.campaignId === null) {
      continue
    }
    campaignOfGoogleAdGroup.set(row.adSetId, row.campaignId)
    if (row.level === "ad") {
      parents.set(adMapKey("google", row.id), {
        network: "google",
        adKey: row.id,
        campaignId: row.campaignId,
        adSetId: row.adSetId,
      })
    }
  }
  for (const ref of network.tiktokAdRefs) {
    if (ref.campaignId) {
      parents.set(adMapKey("tiktok", ref.id), {
        network: "tiktok",
        adKey: ref.id,
        campaignId: ref.campaignId,
        adSetId: ref.adSetId,
      })
    }
  }
  const current = new Set(parents.keys())
  for (const fact of facts) {
    if (fact.adKey === null) {
      continue
    }
    const key = adMapKey(fact.network, fact.adKey)
    const adGroupId =
      fact.network === "google"
        ? (googleAdKeyParts(fact.adKey)?.adGroupId ?? null)
        : null
    const campaignId =
      (adGroupId === null
        ? undefined
        : campaignOfGoogleAdGroup.get(adGroupId)) ?? fact.campaignId
    const found = parents.get(key)
    if (
      campaignId === null ||
      current.has(key) ||
      (found && found.campaignId <= campaignId)
    ) {
      continue
    }
    parents.set(key, {
      network: fact.network,
      adKey: fact.adKey,
      campaignId,
      adSetId: adGroupId,
    })
  }
  return [...parents.values()]
}

/** The Meta ads that run from one of the Pages (`MetaAd.pageId`), as the scoped ads a narrowed report lists without facts. */
export const pageAdsOf = (
  network: NetworkData,
  pageIds: ReadonlySet<string>,
): AttributedRowIdentity[] =>
  network.metaAds
    .filter(
      (ad) => ad.pageId !== null && pageIds.has(ad.pageId) && isListedRow(ad),
    )
    .map((ad) => ({ network: "meta", adKey: ad.adId, campaignId: null }))

/** The facts of the phone rows read per ad, as `parentsOfAdsOf` takes them. */
export const adFactsOfPhoneRows = (
  rows: readonly AttributedPhoneRow[],
): AttributedRowIdentity[] =>
  rows.map((row) => ({
    network: row.network,
    adKey: row.adKey,
    campaignId: row.adKey === null ? row.campaignId : row.storedCampaignId,
  }))

const isGoogleRow = (row: NetworkRow): row is GoogleNetworkRow =>
  "google" in row

const isTiktokRow = (row: NetworkRow): row is TiktokNetworkRow =>
  "tiktok" in row

/** A network's own extra columns of a row: Google's conversions, TikTok's two conversation numbers; none for Meta. */
const conversionsOfRow = (row: NetworkRow): ConversionMetrics => {
  if (isGoogleRow(row)) {
    return {
      ...NO_CONVERSION_METRICS,
      conversions: row.google.conversions,
      conversionsValue: row.google.conversionsValue,
      allConversions: row.google.allConversions,
    }
  }
  return isTiktokRow(row)
    ? { ...NO_CONVERSION_METRICS, ...row.tiktok }
    : NO_CONVERSION_METRICS
}

const NO_ENTITY_STATUS: EntityStatus = {
  status: null,
  configuredStatus: null,
  effectiveStatus: null,
}

/** Which group each status word of Meta's rows (and TikTok's, through `tiktokStatusOf`) is in. */
const GROUP_OF_ROW_STATUS: Readonly<
  Record<NonNullable<EntityStatus["status"]>, StatusGroup | null>
> = {
  active: "on",
  inReview: "on",
  rejected: "on",
  withIssues: "on",
  paused: "off",
  archived: "off",
  deleted: "deleted",
  unknown: null,
}

/** Google's own switch (`configuredStatus`). */
const GROUP_OF_GOOGLE_STATUS: Readonly<Record<string, StatusGroup>> = {
  ENABLED: "on",
  PAUSED: "off",
  REMOVED: "deleted",
}

/** Each network's way from its entity status to a group; a tracking link has none (it is always on). */
const STATUS_GROUP_OF_NETWORK: Partial<
  Record<
    ContactActivityAdProvider,
    (entity: EntityStatus) => StatusGroup | null | undefined
  >
> = {
  meta: (entity) => GROUP_OF_ROW_STATUS[entity.status ?? "unknown"],
  google: (entity) => GROUP_OF_GOOGLE_STATUS[entity.configuredStatus ?? ""],
  tiktok: (entity) =>
    GROUP_OF_ROW_STATUS[tiktokStatusOf(entity.configuredStatus)],
}

/**
 * The group a row is in for the `status` filter, from its own state on its
 * network (never inferred from its children or parents): null when that is
 * not known (a row of our numbers only, a network that did not say). A
 * tracking link is always on.
 */
export function statusGroupOfRow(
  row: Pick<AttributedAdsRow, "network" | "entityStatus">,
): StatusGroup | null {
  if (isTrackingLinkNetwork(row.network)) {
    return "on"
  }
  if (row.network === null || row.entityStatus === null) {
    return null
  }
  return STATUS_GROUP_OF_NETWORK[row.network]?.(row.entityStatus) ?? null
}

/** How many rows are in each group (`statusCounts`). */
export function statusCountsOf(
  rows: readonly AttributedAdsRow[],
): ReadyAdsAttributedAds["statusCounts"] {
  const counts = { on: 0, off: 0, deleted: 0, unknown: 0 }
  for (const row of rows) {
    counts[statusGroupOfRow(row) ?? "unknown"] += 1
  }
  return counts
}

const matchesStatus = (
  row: AttributedAdsRow,
  status: AttributedStatusFilter,
): boolean => {
  const group = statusGroupOfRow(row)
  switch (status) {
    case "all":
      return true
    case "allButDeleted":
      return group !== "deleted"
    default:
      return group === status
  }
}

/** A row's network data: its numbers at its level and its entity data. */
const networkDataOfRow = (row: NetworkRow): NetworkDataValue => ({
  currency: row.currency,
  ...row.metrics,
  ...conversionsOfRow(row),
  ...entityDataOf(row),
})

/** The row's own state on its network; Google's and TikTok's status is their switch (`configuredStatus`): their delivery is not read. */
const entityStatusOf = (row: NetworkRow): EntityStatus => ({
  status: isGoogleRow(row) || isTiktokRow(row) ? null : row.status,
  configuredStatus: row.configuredStatus ?? null,
  effectiveStatus: row.effectiveStatus ?? null,
})

const entityDataOf = (row: NetworkRow | undefined) => ({
  budget: row?.budget
    ? {
        ...row.budget,
        sharedCampaignCount:
          row && isGoogleRow(row)
            ? (row.google.sharedBudget?.campaignCount ?? null)
            : null,
      }
    : null,
  ...(row ? entityStatusOf(row) : NO_ENTITY_STATUS),
  reviewFeedback: row?.reviewFeedback ?? [],
})

/** A Google ad Google has no name for: its type and id (the row's `name` is "<type> <id>"). */
const unnamedAdOf = (row: NetworkRow | undefined): RowDraft["unnamedAd"] =>
  row && isGoogleRow(row) && row.google.nameFromType && row.google.adId
    ? { type: row.google.adType ?? "UNKNOWN", id: row.google.adId }
    : null

/** The identity of a network row of `level`: an ad by its key, a parent by its id under its campaign. */
const identityOfNetworkRow = (
  row: NetworkRow,
  level: AttributedAdsLevel,
): AttributedRowKey => {
  if (level === "ad") {
    return {
      network: row.network,
      adKey: row.id,
      adSetId: null,
      campaignId: null,
    }
  }
  return {
    network: row.network,
    adKey: null,
    adSetId: level === "adSet" ? row.id : null,
    campaignId: level === "campaign" ? row.id : row.campaignId,
  }
}

type SummedAds = {
  currency: string
  metrics: NetworkMetrics[]
  conversions: ConversionMetrics[]
}

/** The network's ads a narrowed parent row sums: Meta's from its ad snapshots, Google's and TikTok's from their ad level read. */
const summableAdsOf = (network: NetworkData) => [
  ...network.metaAds.map((ad) => ({
    network: "meta" as const,
    adKey: ad.adId,
    currency: ad.currency,
    metrics: ad.metrics,
    conversions: NO_CONVERSION_METRICS,
  })),
  ...network.googleAds.map((row) => ({
    network: "google" as const,
    adKey: row.id,
    currency: row.currency,
    metrics: row.metrics,
    conversions: conversionsOfRow(row),
  })),
  ...network.tiktokAds.map((row) => ({
    network: "tiktok" as const,
    adKey: row.id,
    currency: row.currency,
    metrics: row.metrics,
    conversions: conversionsOfRow(row),
  })),
]

/** The networks' own extra columns summed over ads or rows; null where none reported one. */
const sumConversions = (
  parts: readonly ConversionMetrics[],
): ConversionMetrics => ({
  conversions: sumReported(parts.map((part) => part.conversions)),
  conversionsValue: sumReported(parts.map((part) => part.conversionsValue)),
  allConversions: sumReported(parts.map((part) => part.allConversions)),
  tiktokDirectMessageConversations: sumReported(
    parts.map((part) => part.tiktokDirectMessageConversations),
  ),
  tiktokMessagingAppConversations: sumReported(
    parts.map((part) => part.tiktokMessagingAppConversations),
  ),
})

/**
 * Whether a row is not in an ad account the workspace chose. `narrowed` are
 * the networks that narrowed their accounts: a row of such a network whose
 * account is not known (no `adAccountId`: its account was left out, or its
 * read failed or was partial) is not counted, so the choice never silently
 * widens; the network's coverage tells when that leaves the numbers
 * incomplete. A row with no id at its level follows its ad set or campaign;
 * only a row with no id at all stays.
 */
export const isOutsideAccountSelection = (
  draft: Pick<
    RowDraft,
    "network" | "adAccountId" | "shownAdSetId" | "shownCampaignId"
  > &
    AttributedRowKey,
  level: AttributedAdsLevel,
  narrowed: ReadonlySet<string>,
): boolean =>
  draft.network !== null &&
  narrowed.has(draft.network) &&
  draft.adAccountId === null &&
  (idAtLevel(draft, level) !== null ||
    draft.shownAdSetId !== null ||
    draft.shownCampaignId !== null)

/**
 * The drafts of every row of `level`: the networks' rows of the level (their
 * own numbers) united with our fact groups and phone rows.
 * An ad's facts all go to the parents of the ad (`parentsOfAd`); a fact with
 * no ad key keeps the campaign its click stored (one `Ad unknown` / `Ad set
 * unknown` row per network and campaign). Narrowed (`isNarrowed`), a
 * campaign or ad set row's numbers (Meta and Google) are the sum of its
 * `scopedAds` (ads with facts there, and ads of the selected Page), ratios
 * recomputed and reach null: a whole campaign's spend is never shown as
 * filtered spend.
 */
export function buildRowDrafts(input: {
  level: AttributedAdsLevel
  network: NetworkData
  isNarrowed: boolean
  parentsOfAd: readonly ParentsOfAd[]
  /** The ads a narrowed report lists: those with facts in its scope and those that run from the selected Page (`pageAdsOf`). */
  scopedAds: readonly AttributedRowIdentity[]
  conversations: AttributedConversationGroup[]
  orders: AttributedOrderGroup[]
  phoneRows: AttributedPhoneRow[]
}): Map<string, RowDraft> {
  const { level, network } = input
  const isSummed = input.isNarrowed && level !== "ad"
  const parentsOfAd = new Map(
    input.parentsOfAd.map((entry) => [
      adMapKey(entry.network, entry.adKey),
      entry,
    ]),
  )
  const parentsOfKnownAd = (network: string | null, adKey: string) => {
    const found = parentsOfAd.get(adMapKey(network, adKey))
    return {
      campaignId: found?.campaignId ?? null,
      adSetId: found?.adSetId ?? null,
    }
  }
  /** The row a fact is in: its ad, or the ad's parent (an ad-less fact keeps its stored campaign, no ad set). */
  const identityOfFact = (fact: AttributedRowIdentity): AttributedRowKey => {
    const { network: factNetwork, adKey } = fact
    if (level === "ad") {
      return {
        network: factNetwork,
        adKey,
        adSetId: null,
        campaignId: adKey === null ? fact.campaignId : null,
      }
    }
    const parents =
      adKey === null
        ? { campaignId: fact.campaignId, adSetId: null }
        : parentsOfKnownAd(factNetwork, adKey)
    return {
      network: factNetwork,
      adKey: null,
      adSetId: level === "adSet" ? parents.adSetId : null,
      campaignId: parents.campaignId,
    }
  }

  const drafts = new Map<string, RowDraft>()
  const draftOf = (identity: AttributedRowKey): RowDraft => {
    const key = rowKeyOf(identity, level)
    const found = drafts.get(key)
    if (found) {
      return found
    }
    // An ad shows its parents; a parent row (or an unknown ad) is its own.
    const shown =
      identity.adKey === null
        ? { campaignId: identity.campaignId, adSetId: identity.adSetId }
        : parentsOfKnownAd(identity.network, identity.adKey)
    const created: RowDraft = {
      ...identity,
      key,
      shownCampaignId: shown.campaignId,
      shownAdSetId: shown.adSetId,
      name: null,
      campaignName: null,
      adSetName: null,
      adAccountId: null,
      creativeId: null,
      creativeName: null,
      unnamedAd: null,
      isInScope: false,
      conversations: 0,
      phones: 0,
      orders: { newOrders: 0, closedOrders: 0, unknownOrders: 0 },
      revenue: new Map(),
      entityStatus: null,
      networkData: null,
    }
    drafts.set(key, created)
    return created
  }

  for (const row of networkRowsOf(network).filter(isListedRow)) {
    draftOf(identityOfNetworkRow(row, level))
  }

  const factDraftOf = (identity: AttributedRowKey): RowDraft => {
    const draft = draftOf(identity)
    draft.isInScope = true
    return draft
  }
  for (const group of input.conversations) {
    factDraftOf(identityOfFact(group)).conversations += group.count
  }
  for (const group of input.orders) {
    const draft = factDraftOf(identityOfFact(group))
    draft.orders = sumOrderCounts([draft.orders, group])
    if (group.currency !== null && group.closedOrders > 0) {
      addRevenue(draft.revenue, group.currency, group.revenue)
    }
  }
  // A phone row is already one report row (its own distinct count).
  for (const row of input.phoneRows) {
    factDraftOf(row).phones = row.count
  }

  // An ad in scope with no fact (it runs from the selected Page) still has
  // its row, and its parents theirs even when the network lists none of them.
  for (const ad of input.scopedAds) {
    if (ad.adKey !== null) {
      draftOf(identityOfFact(ad)).isInScope = true
    }
  }

  const summed = new Map<string, SummedAds>()
  if (isSummed) {
    const eligible = new Set(
      input.scopedAds.flatMap((ad) =>
        ad.adKey === null ? [] : [adMapKey(ad.network, ad.adKey)],
      ),
    )
    for (const ad of summableAdsOf(network)) {
      if (!eligible.has(adMapKey(ad.network, ad.adKey))) {
        continue
      }
      const key = rowKeyOf(
        identityOfFact({
          network: ad.network,
          adKey: ad.adKey,
          campaignId: null,
        }),
        level,
      )
      const found = summed.get(key)
      if (found) {
        found.metrics.push(ad.metrics)
        found.conversions.push(ad.conversions)
      } else {
        summed.set(key, {
          currency: ad.currency,
          metrics: [ad.metrics],
          conversions: [ad.conversions],
        })
      }
    }
  }
  fillNetworkData({ drafts, level, network, summed: isSummed ? summed : null })
  return drafts
}

const parentAccountKey = (
  network: string,
  level: AttributedAdsLevel,
  id: string | null,
): string => `${network}:${level}:${id ?? ""}`

/** A row's account: its own id's, else its ad set's, else its campaign's (a row follows its parents). */
const accountOfParentsOf = (
  accounts: ReadonlyMap<string, string>,
  draft: RowDraft,
  level: AttributedAdsLevel,
): string | undefined => {
  const network = draft.network ?? ""
  const candidates: [AttributedAdsLevel, string | null][] = [
    [level, idAtLevel(draft, level)],
    ["adSet", draft.shownAdSetId],
    ["campaign", draft.shownCampaignId],
  ]
  for (const [at, id] of candidates) {
    const found =
      id === null ? undefined : accounts.get(parentAccountKey(network, at, id))
    if (found) {
      return found
    }
  }
  return
}

/**
 * The ad account of each campaign and ad set the ads we know of belong to. A
 * parent the network no longer lists as a row (an archived or deleted
 * campaign, or one read without insights under an inbox or channel filter) is
 * still in the account its ads are in: absence from the inventory never means
 * another account.
 */
function parentAccountsOf(network: NetworkData): Map<string, string> {
  const accounts = new Map<string, string>()
  const add = (
    networkName: string,
    ad: {
      adAccountId: string
      campaignId: string | null
      adSetId: string | null
    },
  ) => {
    if (!ad.adAccountId) {
      return
    }
    for (const level of ["campaign", "adSet"] as const) {
      const id = level === "campaign" ? ad.campaignId : ad.adSetId
      if (id !== null) {
        accounts.set(parentAccountKey(networkName, level, id), ad.adAccountId)
      }
    }
  }
  for (const ad of network.metaAds) {
    add("meta", ad)
  }
  for (const ref of network.tiktokAdRefs) {
    add("tiktok", ref)
  }
  for (const row of network.tiktokAds) {
    add("tiktok", row)
  }
  // Parents the networks list themselves (campaign or ad set rows).
  for (const [name, rows] of [
    ["meta", network.metaRows],
    ["tiktok", network.tiktokRows],
  ] as const) {
    for (const row of rows) {
      if (row.level !== "ad" && row.adAccountId) {
        accounts.set(parentAccountKey(name, row.level, row.id), row.adAccountId)
      }
    }
  }
  return accounts
}

/** The names of campaigns and ad sets the networks gave, for rows whose own read did not name them. */
function parentNamesOf(network: NetworkData) {
  const campaigns = new Map<string, string>()
  const adSets = new Map<string, string>()
  const parts = [
    ...network.metaAds,
    ...[...network.googleRows, ...network.tiktokRows, ...network.tiktokAds].map(
      (row) => ({
        campaignId: row.campaignId,
        campaignName: row.campaignName,
        adSetId: row.adSetId,
        adSetName: row.adSetName,
      }),
    ),
  ]
  for (const part of parts) {
    if (part.campaignId !== null && part.campaignName !== null) {
      campaigns.set(part.campaignId, part.campaignName)
    }
    if (part.adSetId !== null && part.adSetName !== null) {
      adSets.set(part.adSetId, part.adSetName)
    }
  }
  return { campaigns, adSets }
}

/**
 * Each draft's network data and names: the network row's own (or, narrowed,
 * a parent's sum of its ads in `summed` with the row's entity data); names
 * the network did not give on the row come from its other rows.
 */
function fillNetworkData(input: {
  drafts: Map<string, RowDraft>
  level: AttributedAdsLevel
  network: NetworkData
  summed: Map<string, SummedAds> | null
}): void {
  const { drafts, level, network, summed } = input
  const nativeByKey = new Map(
    networkRowsOf(network).map((row) => [
      rowKeyOf(identityOfNetworkRow(row, level), level),
      row,
    ]),
  )
  const names = parentNamesOf(network)
  const accountOfParents = parentAccountsOf(network)
  const creativeByAdId =
    level === "ad"
      ? new Map(network.metaAds.map((ad) => [ad.adId, ad]))
      : undefined
  for (const draft of drafts.values()) {
    if (draft.network === null) {
      continue
    }
    const creativeAd =
      draft.network === "meta" && draft.adKey !== null
        ? creativeByAdId?.get(draft.adKey)
        : undefined
    draft.creativeId = creativeAd?.creativeId ?? null
    draft.creativeName = creativeAd?.creativeName ?? null
    const native = nativeByKey.get(draft.key)
    draft.name = native?.name ?? null
    // A tracking link has no ad account.
    draft.adAccountId =
      native?.adAccountId ||
      accountOfParentsOf(accountOfParents, draft, level) ||
      null
    draft.unnamedAd = unnamedAdOf(native)
    // A tracking link has no delivery state; the status filter counts it as on.
    draft.entityStatus =
      native && !isTrackingLinkNetwork(native.network)
        ? entityStatusOf(native)
        : null
    draft.campaignName =
      native?.campaignName ??
      (draft.shownCampaignId === null
        ? null
        : (names.campaigns.get(draft.shownCampaignId) ?? null))
    draft.adSetName =
      native?.adSetName ??
      (draft.shownAdSetId === null
        ? null
        : (names.adSets.get(draft.shownAdSetId) ?? null))
    if (level === "campaign") {
      draft.name ??= draft.campaignName
    } else if (level === "adSet") {
      draft.name ??= draft.adSetName
    }
    if (!summed) {
      draft.networkData =
        native && !isCostlessTrackingRow(native)
          ? networkDataOfRow(native)
          : null
      continue
    }
    const ads = summed.get(draft.key)
    draft.networkData = ads
      ? {
          currency: ads.currency,
          ...sumNetworkMetrics(ads.metrics),
          ...sumConversions(ads.conversions),
          ...entityDataOf(native),
        }
      : null
  }
}

/** A finished row: our numbers are null where the range is not counted. */
export function toRow(
  draft: RowDraft,
  counted: { conversations: boolean; orders: boolean },
  clickedAdKeys?: ReadonlyMap<string, string[]>,
): AttributedAdsRow {
  const storedKeys =
    draft.adKey === null
      ? undefined
      : clickedAdKeys?.get(adMapKey(draft.network, draft.adKey))
  // Never truncate silently: a truncated list would drop clicks from the
  // "contacts who clicked" list without saying so. The cap is the filter's
  // (`MAX_CLICKED_AD_KEYS`); the TikTok docs saved for this work state no
  // maximum of creatives per Upgraded Smart+ ad (only "up to 100" ids per
  // `ad_ids` filter), so the cap is not a documented creative limit.
  const isClickedKeysOverCap =
    storedKeys !== undefined && storedKeys.length > MAX_CLICKED_AD_KEYS
  const orders = counted.orders
    ? orderCountMetricsOf(draft.orders, draft.revenue)
    : NOT_COUNTED_ORDER_COUNTS
  return {
    key: draft.key,
    network: draft.network,
    adKey: draft.adKey,
    ...(storedKeys && !isClickedKeysOverCap
      ? { clickedAdKeys: storedKeys }
      : {}),
    ...(isClickedKeysOverCap ? { clickedContactsUnavailable: true } : {}),
    campaignId: draft.shownCampaignId,
    name: draft.name,
    campaignName: draft.campaignName,
    adSetId: draft.shownAdSetId,
    adSetName: draft.adSetName,
    adAccountId: draft.adAccountId,
    creativeId: draft.creativeId,
    creativeName: draft.creativeName,
    unnamedAd: draft.unnamedAd,
    entityStatus: draft.entityStatus,
    conversations: counted.conversations ? draft.conversations : null,
    phones: counted.conversations ? draft.phones : null,
    ...orders,
    networkData: draft.networkData,
  }
}

const matchesSearch = (row: AttributedAdsRow, needle: string): boolean =>
  [
    row.name,
    row.campaignName,
    row.adSetName,
    row.adKey,
    row.adSetId,
    row.campaignId,
  ].some((value) => value?.toLowerCase().includes(needle))

/** The rows the request's filters keep (before sorting and paging). */
export function matchingRows(
  rows: readonly AttributedAdsRow[],
  input: Pick<
    ParsedAdsAttributedAdsInput,
    | "adAccountId"
    | "creativeId"
    | "campaignId"
    | "adSetId"
    | "search"
    | "status"
    | "withConversationsOnly"
  >,
): AttributedAdsRow[] {
  const needle = input.search?.toLowerCase()
  const status = input.status ?? "all"
  return rows.filter(
    (row) =>
      (input.adAccountId === undefined ||
        row.adAccountId === input.adAccountId) &&
      (input.creativeId === undefined || row.creativeId === input.creativeId) &&
      (input.campaignId === undefined || row.campaignId === input.campaignId) &&
      (input.adSetId === undefined || row.adSetId === input.adSetId) &&
      matchesStatus(row, status) &&
      (!input.withConversationsOnly || (row.conversations ?? 0) > 0) &&
      (!needle || matchesSearch(row, needle)),
  )
}

type SortValue = number | bigint | string | null

type AmountKey =
  | "spend"
  | "cpc"
  | "cpm"
  | "linkCpc"
  | "purchaseValue"
  | "conversionsValue"

const amountIn = (
  row: AttributedAdsRow,
  key: AmountKey,
  currency: string | undefined,
): number | null =>
  row.networkData && row.networkData.currency === currency
    ? row.networkData[key]
    : null

const sortValueOf = (
  row: AttributedAdsRow,
  key: AttributedAdsSortKey,
  currency: string | undefined,
): SortValue => {
  switch (key) {
    case "name":
      return row.name?.toLowerCase() ?? null
    case "revenue": {
      const entry = row.revenueByCurrency?.find((r) => r.currency === currency)
      return entry ? toUnits(entry.amount) : null
    }
    case "spend":
    case "cpc":
    case "cpm":
    case "linkCpc":
    case "purchaseValue":
    case "conversionsValue":
      return amountIn(row, key, currency)
    case "impressions":
    case "clicks":
    case "ctr":
    case "reach":
    case "frequency":
    case "linkClicks":
    case "linkCtr":
    case "leads":
    case "newMessagingConversations":
    case "messagingConversationsStarted":
    case "purchases":
    case "purchaseRoas":
    case "comments":
    case "conversions":
    case "allConversions":
    case "tiktokDirectMessageConversations":
    case "tiktokMessagingAppConversations":
      return row.networkData?.[key] ?? null
    default:
      return row[key]
  }
}

const compare = (a: number | bigint | string, b: number | bigint | string) => {
  if (a === b) {
    return 0
  }
  return a < b ? -1 : 1
}

/** Every matching row sorted: nulls last either way, ties by `key`. */
export function sortRows(
  rows: readonly AttributedAdsRow[],
  input: Pick<
    ParsedAdsAttributedAdsInput,
    "sortBy" | "sortDirection" | "sortCurrency"
  >,
): AttributedAdsRow[] {
  const direction = input.sortDirection === "asc" ? 1 : -1
  return rows
    .map((row) => ({
      row,
      value: sortValueOf(row, input.sortBy, input.sortCurrency),
    }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) {
        if (a.value !== b.value) {
          return a.value === null ? 1 : -1
        }
      } else if (a.value !== b.value) {
        return direction * compare(a.value, b.value)
      }
      return compare(a.row.key, b.row.key)
    })
    .map((entry) => entry.row)
}

/** One page of rows already sorted by `sortRows`. */
export function pageRows(
  sorted: readonly AttributedAdsRow[],
  input: Pick<ParsedAdsAttributedAdsInput, "page" | "perPage">,
): { rows: AttributedAdsRow[]; totalCount: number; pageCount: number } {
  const start = (input.page - 1) * input.perPage
  return {
    rows: sorted.slice(start, start + input.perPage),
    totalCount: sorted.length,
    pageCount: Math.ceil(sorted.length / input.perPage),
  }
}

/** Networks count clicks, actions and conversions differently: over several networks only spend, impressions and CPM have a total. */
const NO_CROSS_NETWORK_TOTAL = {
  clicks: null,
  ctr: null,
  cpc: null,
  linkClicks: null,
  linkCtr: null,
  linkCpc: null,
  leads: null,
  newMessagingConversations: null,
  messagingConversationsStarted: null,
  purchases: null,
  purchaseValue: null,
  purchaseRoas: null,
  comments: null,
  conversions: null,
  conversionsValue: null,
  allConversions: null,
  tiktokDirectMessageConversations: null,
  tiktokMessagingAppConversations: null,
} as const satisfies Partial<
  Record<keyof NetworkMetrics | keyof ConversionMetrics, null>
>

/**
 * The totals of the matching rows: sums, with `closeRate` recomputed and
 * `phones` given by the caller (a distinct count is never a sum of rows).
 * Network numbers are summed per currency with the ratios recomputed; reach
 * and frequency have none, and only spend, impressions and CPM have one
 * unless the report is over one network (`isOneNetwork`).
 */
export function totalsOf(input: {
  rows: readonly AttributedAdsRow[]
  phones: number | null
  counted: { conversations: boolean; orders: boolean }
  isOneNetwork: boolean
}): ReadyAdsAttributedAds["totals"] {
  const { rows, counted } = input
  const revenue = new Map<string, bigint>()
  const metricsByCurrency = new Map<
    string,
    (NetworkMetrics & ConversionMetrics)[]
  >()
  const typedSpendByCurrency = new Map<string, number>()
  for (const row of rows) {
    for (const entry of row.revenueByCurrency ?? []) {
      addRevenue(revenue, entry.currency, entry.amount)
    }
    if (row.networkData) {
      const { currency } = row.networkData
      // A tracking link adds its spend only: its zero impressions and clicks
      // must not lower the CPM, CTR or CPC of the networks' own rows.
      if (isTrackingLinkNetwork(row.network)) {
        typedSpendByCurrency.set(
          currency,
          (typedSpendByCurrency.get(currency) ?? 0) + row.networkData.spend,
        )
        continue
      }
      metricsByCurrency.set(currency, [
        ...(metricsByCurrency.get(currency) ?? []),
        row.networkData,
      ])
    }
  }
  for (const currency of typedSpendByCurrency.keys()) {
    if (!metricsByCurrency.has(currency)) {
      metricsByCurrency.set(currency, [])
    }
  }
  return {
    conversations: counted.conversations
      ? rows.reduce((sum, row) => sum + (row.conversations ?? 0), 0)
      : null,
    phones: counted.conversations ? input.phones : null,
    ...(counted.orders
      ? orderCountMetricsOf(sumOrderCounts(rows), revenue)
      : NOT_COUNTED_ORDER_COUNTS),
    networkByCurrency: [...metricsByCurrency.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, parts]) => {
        const {
          reach: _reach,
          frequency: _frequency,
          ...sums
        } = sumNetworkMetrics(parts)
        const withConversions = {
          ...sums,
          // Only typed-in costs in this currency: no row has impressions or clicks, so no total (never 0).
          impressions: parts.length > 0 ? sums.impressions : null,
          clicks: parts.length > 0 ? sums.clicks : null,
          spend: sums.spend + (typedSpendByCurrency.get(currency) ?? 0),
          ...sumConversions(parts),
        }
        return input.isOneNetwork
          ? { currency, ...withConversions }
          : { currency, ...withConversions, ...NO_CROSS_NETWORK_TOTAL }
      }),
  }
}

/** The identity of a row as the phone total query matches it. */
export const identityOfRow = (
  row: AttributedAdsRow,
  level: AttributedAdsLevel,
): AttributedRowKey => ({
  network: row.network,
  adKey: row.adKey,
  adSetId: level === "adSet" ? row.adSetId : null,
  campaignId: level !== "ad" || row.adKey === null ? row.campaignId : null,
})
