import type {
  AttributedConversationGroup,
  AttributedFactGroup,
  AttributedOrderGroup,
  AttributedPhoneRow,
  AttributedRowIdentity,
  CampaignOfAd,
} from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import { deliveryRatiosOf } from "../ads-analytics/ad-performance-report-rows"
import type { MetaAdRow, NetworkData } from "./attributed-ads-network"
import type {
  AttributedAdsLevel,
  AttributedAdsRow,
  AttributedAdsSortKey,
  ParsedAdsAttributedAdsInput,
  ReadyAdsAttributedAds,
} from "./attributed-ads-schema"
import { closeRateOf, fromUnits, toUnits } from "./time-report-orders"

type Delivery = {
  currency: string
  spend: number
  impressions: number
  clicks: number
  status: NonNullable<AttributedAdsRow["networkData"]>["status"]
}

type OrderCounts = {
  newOrders: number
  closedOrders: number
  unknownOrders: number
}

const addDelivery = (
  into: Delivery | null,
  add: Omit<Delivery, "status">,
): Delivery => ({
  currency: add.currency,
  spend: (into?.spend ?? 0) + add.spend,
  impressions: (into?.impressions ?? 0) + add.impressions,
  clicks: (into?.clicks ?? 0) + add.clicks,
  status: null,
})

/** A report row while it is assembled from the network's rows and our fact groups. */
export type RowDraft = AttributedRowIdentity & {
  key: string
  /** The row's campaign as shown (for an ad: the campaign of the ad). */
  shownCampaignId: string | null
  name: string | null
  campaignName: string | null
  adAccountId: string | null
  /** Some fact of the range is credited to it (a network-only row has none). */
  hasFacts: boolean
  conversations: number
  phones: number
  orders: OrderCounts
  revenue: Map<string, bigint>
  delivery: Delivery | null
}

const UNKNOWN_AD_MARK = ":"

/**
 * The row key: `<network>:<ad key or campaign id>`; at ad level an `Ad
 * unknown` row is `<network>::<campaign id>` (`<network>:` with no campaign
 * either). Real ids are never empty and never start with a colon.
 */
const rowKeyOf = (
  identity: AttributedRowIdentity,
  level: AttributedAdsLevel,
): string => {
  const network = identity.network ?? ""
  if (level === "campaign" || identity.campaignId === null) {
    return `${network}:${identity.adKey ?? identity.campaignId ?? ""}`
  }
  return `${network}:${UNKNOWN_AD_MARK}${identity.campaignId}`
}

const adMapKey = (network: string | null, adKey: string): string =>
  `${network ?? ""}:${adKey}`

/** A Meta ad is listed when it delivered in the range or is not archived or deleted (as on the old Ads page). */
const isListedMetaAd = (row: MetaAdRow): boolean =>
  row.hadDelivery || (row.status !== "deleted" && row.status !== "archived")

type AdFact = Pick<AttributedFactGroup, "network" | "adKey" | "campaignId">

/**
 * The campaign of every ad with facts or a network row: the network's current
 * campaign (Meta), else the smallest campaign its facts in range stored. One
 * campaign per ad, used by both levels, the `campaignId` filter and the phone
 * recounts, so a campaign row always equals its ads.
 */
export function campaignOfAdsOf(
  network: NetworkData,
  facts: readonly AdFact[],
): CampaignOfAd[] {
  const campaigns = new Map<string, CampaignOfAd>()
  for (const row of network.metaAds) {
    if (row.campaignId) {
      campaigns.set(adMapKey("meta", row.adId), {
        network: "meta",
        adKey: row.adId,
        campaignId: row.campaignId,
      })
    }
  }
  const current = new Set(campaigns.keys())
  for (const fact of facts) {
    if (fact.adKey === null || fact.campaignId === null) {
      continue
    }
    const key = adMapKey(fact.network, fact.adKey)
    const found = campaigns.get(key)
    if (current.has(key) || (found && found.campaignId <= fact.campaignId)) {
      continue
    }
    campaigns.set(key, {
      network: fact.network,
      adKey: fact.adKey,
      campaignId: fact.campaignId,
    })
  }
  return [...campaigns.values()]
}

/** The facts of the phone rows read per ad, as `campaignOfAdsOf` takes them. */
export const adFactsOfPhoneRows = (
  rows: readonly AttributedPhoneRow[],
): AdFact[] =>
  rows.map((row) => ({
    network: row.network,
    adKey: row.adKey,
    campaignId: row.adKey === null ? row.campaignId : row.storedCampaignId,
  }))

/**
 * The drafts of every row: the network's rows (Meta per ad, summed per
 * campaign; Google per campaign) united with our fact groups and phone rows.
 * An ad's facts all go to the campaign of the ad (`campaignOfAd`); a fact with
 * no ad key keeps the campaign its click stored (one `Ad unknown` row per
 * network and campaign).
 */
export function buildRowDrafts(input: {
  level: AttributedAdsLevel
  network: NetworkData
  campaignOfAd: readonly CampaignOfAd[]
  conversations: AttributedConversationGroup[]
  orders: AttributedOrderGroup[]
  phoneRows: AttributedPhoneRow[]
}): Map<string, RowDraft> {
  const { level, network } = input
  const campaignOfAd = new Map(
    input.campaignOfAd.map((entry) => [
      adMapKey(entry.network, entry.adKey),
      entry.campaignId,
    ]),
  )
  const campaignOf = (fact: AdFact): string | null =>
    fact.adKey === null
      ? fact.campaignId
      : (campaignOfAd.get(adMapKey(fact.network, fact.adKey)) ?? null)
  const identityOf = (fact: AdFact): AttributedRowIdentity => {
    if (level === "ad") {
      return {
        network: fact.network,
        adKey: fact.adKey,
        campaignId: fact.adKey === null ? fact.campaignId : null,
      }
    }
    return { network: fact.network, adKey: null, campaignId: campaignOf(fact) }
  }

  const drafts = new Map<string, RowDraft>()
  const draftOf = (fact: AdFact): RowDraft => {
    const identity = identityOf(fact)
    const key = rowKeyOf(identity, level)
    const found = drafts.get(key)
    if (found) {
      return found
    }
    const created: RowDraft = {
      ...identity,
      key,
      shownCampaignId: campaignOf(fact),
      name: null,
      campaignName: null,
      adAccountId: null,
      hasFacts: false,
      conversations: 0,
      phones: 0,
      orders: { newOrders: 0, closedOrders: 0, unknownOrders: 0 },
      revenue: new Map(),
      delivery: null,
    }
    drafts.set(key, created)
    return created
  }

  for (const ad of network.metaAds.filter(isListedMetaAd)) {
    const delivery = {
      currency: ad.currency,
      spend: ad.spend,
      impressions: ad.impressions,
      clicks: ad.clicks,
    }
    const draft = draftOf({
      network: "meta",
      adKey: ad.adId,
      campaignId: ad.campaignId,
    })
    if (level === "ad") {
      draft.name = ad.adName
      draft.campaignName = ad.campaignName
      draft.adAccountId = ad.adAccountId
      draft.delivery = { ...delivery, status: ad.status }
    } else {
      draft.name = ad.campaignName
      draft.delivery = addDelivery(draft.delivery, delivery)
    }
  }
  if (level === "campaign") {
    for (const campaign of network.googleCampaigns) {
      const draft = draftOf({
        network: "google",
        adKey: null,
        campaignId: campaign.campaignId,
      })
      draft.name = campaign.campaignName
      draft.delivery = addDelivery(null, campaign)
    }
  }

  const factDraftOf = (fact: AdFact): RowDraft => {
    const draft = draftOf(fact)
    draft.hasFacts = true
    return draft
  }
  for (const group of input.conversations) {
    factDraftOf(group).conversations += group.count
  }
  for (const group of input.orders) {
    const draft = factDraftOf(group)
    draft.orders.newOrders += group.newOrders
    draft.orders.closedOrders += group.closedOrders
    draft.orders.unknownOrders += group.unknownOrders
    if (group.currency !== null && group.closedOrders > 0) {
      draft.revenue.set(
        group.currency,
        (draft.revenue.get(group.currency) ?? 0n) + toUnits(group.revenue),
      )
    }
  }
  // A phone row is already one report row (its own distinct count).
  for (const row of input.phoneRows) {
    factDraftOf(row).phones = row.count
  }

  const googleCampaignName = new Map(
    network.googleCampaigns.map((row) => [row.campaignId, row.campaignName]),
  )
  for (const draft of drafts.values()) {
    if (draft.network === "google" && draft.shownCampaignId !== null) {
      const name = googleCampaignName.get(draft.shownCampaignId) ?? null
      draft.campaignName ??= name
      if (level === "campaign") {
        draft.name ??= name
      }
    }
  }
  return drafts
}

const revenueOf = (
  revenue: Map<string, bigint>,
): NonNullable<AttributedAdsRow["revenueByCurrency"]> =>
  [...revenue]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, units]) => ({ currency, amount: fromUnits(units) }))

const networkDataOf = (
  delivery: Delivery | null,
): AttributedAdsRow["networkData"] =>
  delivery && {
    ...delivery,
    ...deliveryRatiosOf(delivery),
  }

/** A finished row: our numbers are null where the range is not counted. */
export function toRow(
  draft: RowDraft,
  counted: { conversations: boolean; orders: boolean },
): AttributedAdsRow {
  const orders = counted.orders
    ? {
        ...draft.orders,
        closeRate: closeRateOf(draft.orders),
        revenueByCurrency: revenueOf(draft.revenue),
      }
    : {
        newOrders: null,
        closedOrders: null,
        unknownOrders: null,
        closeRate: null,
        revenueByCurrency: null,
      }
  return {
    key: draft.key,
    network: draft.network,
    adKey: draft.adKey,
    campaignId: draft.shownCampaignId,
    name: draft.name,
    campaignName: draft.campaignName,
    adAccountId: draft.adAccountId,
    conversations: counted.conversations ? draft.conversations : null,
    phones: counted.conversations ? draft.phones : null,
    ...orders,
    networkData: networkDataOf(draft.delivery),
  }
}

const matchesSearch = (row: AttributedAdsRow, needle: string): boolean =>
  [row.name, row.campaignName, row.adKey, row.campaignId].some((value) =>
    value?.toLowerCase().includes(needle),
  )

/** The rows the request's filters keep (before sorting and paging). */
export function matchingRows(
  rows: readonly AttributedAdsRow[],
  input: Pick<
    ParsedAdsAttributedAdsInput,
    "campaignId" | "search" | "withConversationsOnly"
  >,
): AttributedAdsRow[] {
  const needle = input.search?.toLowerCase()
  return rows.filter(
    (row) =>
      (input.campaignId === undefined || row.campaignId === input.campaignId) &&
      (!input.withConversationsOnly || (row.conversations ?? 0) > 0) &&
      (!needle || matchesSearch(row, needle)),
  )
}

type SortValue = number | bigint | string | null

const amountIn = (
  row: AttributedAdsRow,
  key: "spend" | "cpc" | "cpm",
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
      return amountIn(row, key, currency)
    case "impressions":
    case "clicks":
    case "ctr":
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

/** Every matching row sorted (nulls last either way, ties by `key`), then the page. */
export function sortAndPage(
  rows: readonly AttributedAdsRow[],
  input: Pick<
    ParsedAdsAttributedAdsInput,
    "sortBy" | "sortDirection" | "sortCurrency" | "page" | "perPage"
  >,
): { rows: AttributedAdsRow[]; totalCount: number; pageCount: number } {
  const direction = input.sortDirection === "asc" ? 1 : -1
  const sorted = rows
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
  const start = (input.page - 1) * input.perPage
  return {
    rows: sorted.slice(start, start + input.perPage).map((entry) => entry.row),
    totalCount: sorted.length,
    pageCount: Math.ceil(sorted.length / input.perPage),
  }
}

const sumOrNull = (
  rows: readonly AttributedAdsRow[],
  pick: (row: AttributedAdsRow) => number | null,
  counted: boolean,
): number | null =>
  counted ? rows.reduce((sum, row) => sum + (pick(row) ?? 0), 0) : null

/**
 * The totals of the matching rows: sums, with `closeRate` recomputed and
 * `phones` given by the caller (a distinct count is never a sum of rows).
 * Networks count clicks differently: clicks, CTR and CPC have a total only
 * when the report is over one network (`isOneNetwork`).
 */
export function totalsOf(input: {
  rows: readonly AttributedAdsRow[]
  phones: number | null
  counted: { conversations: boolean; orders: boolean }
  isOneNetwork: boolean
}): ReadyAdsAttributedAds["totals"] {
  const { rows, counted } = input
  const revenue = new Map<string, bigint>()
  const delivery = new Map<string, Delivery>()
  for (const row of rows) {
    for (const entry of row.revenueByCurrency ?? []) {
      revenue.set(
        entry.currency,
        (revenue.get(entry.currency) ?? 0n) + toUnits(entry.amount),
      )
    }
    if (row.networkData) {
      const { currency } = row.networkData
      delivery.set(
        currency,
        addDelivery(delivery.get(currency) ?? null, row.networkData),
      )
    }
  }
  const newOrders = sumOrNull(rows, (row) => row.newOrders, counted.orders)
  const closedOrders = sumOrNull(
    rows,
    (row) => row.closedOrders,
    counted.orders,
  )
  const unknownOrders = sumOrNull(
    rows,
    (row) => row.unknownOrders,
    counted.orders,
  )
  return {
    conversations: sumOrNull(
      rows,
      (row) => row.conversations,
      counted.conversations,
    ),
    phones: counted.conversations ? input.phones : null,
    newOrders,
    closedOrders,
    unknownOrders,
    closeRate:
      newOrders === null || closedOrders === null || unknownOrders === null
        ? null
        : closeRateOf({ newOrders, closedOrders, unknownOrders }),
    revenueByCurrency: counted.orders ? revenueOf(revenue) : null,
    networkByCurrency: [...delivery.values()]
      .sort((a, b) => a.currency.localeCompare(b.currency))
      .map(({ status: _status, ...sums }) => {
        const ratios = deliveryRatiosOf(sums)
        return input.isOneNetwork
          ? { ...sums, ...ratios }
          : { ...sums, ...ratios, clicks: null, ctr: null, cpc: null }
      }),
  }
}

/** The identity of a row as the phone total query matches it. */
export const identityOfRow = (
  row: AttributedAdsRow,
  level: AttributedAdsLevel,
): AttributedRowIdentity => ({
  network: row.network,
  adKey: row.adKey,
  campaignId:
    level === "campaign" || row.adKey === null ? row.campaignId : null,
})
