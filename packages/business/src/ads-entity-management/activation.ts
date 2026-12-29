import type { DatabaseClient } from "@chatbotx.io/database/client"
import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import {
  type ActivationCount,
  type AdsBudgetObject,
  adsCommitmentRepository,
  adsExposureRepository,
} from "@chatbotx.io/database/repositories/ads-create"
import { metaCurrencyDecimals } from "@chatbotx.io/integration-facebook-ads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import {
  type AdsEntityLive,
  adsAdapterOf,
  type CountedBudgetBasis,
} from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import {
  type DailyEquivalent,
  dailyEquivalent,
  type ExposureResource,
  judgeCommittedExposure,
  wholeDaysLeft,
} from "./committed-exposure"
import type { EntityChangeCode } from "./entity-change-schema"
import type { EntityStatusCode } from "./schema"
import { maximumOf, type SpendGuardSettings } from "./spend-guard"
import { getSpendGuardRails, guardSettingsOf } from "./spend-guard-rails-read"

/**
 * THE activation service of the product: every path that turns an ad object ON
 * (the single and bulk status switch, the ad wizard's publish, and the paths
 * later PRs add) asks `guardActivation` BEFORE anything is sent and
 * `settleActivation` after. It applies the spend guard rails to the money the
 * call switches on, counted together with everything ChatbotX committed in the
 * last 24 hours (a shared budget once; a create's reservation is converted, not
 * charged twice). Nothing here sends to a network.
 */

/** What each network calls "switched on" in the inventory's `configuredStatus`. */
export const ON_CONFIGURED_STATUSES: Readonly<Record<string, string[]>> = {
  meta: ["ACTIVE"],
  google: ["ENABLED"],
  tiktok: ["ENABLE"],
}

/** A target the sync has not seen for this long is no evidence of its budget. */
export const INVENTORY_EVIDENCE_MAX_AGE_MS = 24 * 60 * 60 * 1000
/** The currency of a budget whose currency nobody knows. */
const UNKNOWN_CURRENCY = ""
const DIGITS_ONLY = /^\d+$/
const COMMITMENT_WINDOW_MS = 24 * 60 * 60 * 1000
const AVERAGE_SPEND_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000

type GuardRefusalCode = Extract<
  EntityStatusCode,
  | "aboveMaximum"
  | "confirmSpendRequired"
  | "maximumUnverifiable"
  | "inventoryUnavailable"
  | "providerUnavailable"
  | "tooSoon"
  | "throttled"
  | "permissionMissing"
  | "reconnectRequired"
>

/** One budget resource an activation counted, and which of the call's ids stand behind it. */
type CountedResource = ActivationCount & {
  contributors: readonly string[]
}

export type ActivationGuard =
  | {
      kind: "proceed"
      counted: CountedResource[]
      /** The budgets the verdict was judged on, for the writer's last look. */
      budgets?: CountedBudgetBasis[]
      /** Every object whose budget the verdict depends on (the targets, their parents, the ad sets that turn on with them), for the writer's last look at pending changes. */
      watched?: string[]
    }
  | { kind: "refused"; code: GuardRefusalCode; retryAfterSeconds?: number }

export type BudgetResource = {
  network: string
  adAccountKey: string
  resourceKey: string
  currency: string
  decimals: number
  /** Null: the budget could not be brought to daily terms. */
  dailyMinor: bigint | null
  contributors: string[]
  /** The object and budget this resource was judged on. */
  basis?: CountedBudgetBasis
}

const identityOf = (resource: {
  network: string
  adAccountKey: string
  resourceKey: string
}): string =>
  `${resource.network}:${resource.adAccountKey}:${resource.resourceKey}`

/** The sync saw the object since `evidenceSince` (ms): older is no evidence of its budget. */
const isRecentlySeen = (
  object: AdsBudgetObject,
  evidenceSince: number,
): boolean =>
  object.lastSeenAt !== null && object.lastSeenAt.getTime() >= evidenceSince

const isOn = (network: string, object: AdsBudgetObject): boolean =>
  object.configuredStatus !== null &&
  (ON_CONFIGURED_STATUSES[network] ?? []).includes(object.configuredStatus)

/** The budget an object holds as stored (a daily one wins), or as the network shows it now when `live` is given. */
function budgetOf(
  object: AdsBudgetObject,
  live: AdsEntityLive | undefined,
): { period: "daily" | "lifetime"; amount: string } | null {
  if (live) {
    return live.budget
      ? { period: live.budget.period, amount: live.budget.amount }
      : null
  }
  if (object.dailyBudget !== null) {
    return { period: "daily", amount: object.dailyBudget }
  }
  return object.lifetimeBudget === null
    ? null
    : { period: "lifetime", amount: object.lifetimeBudget }
}

/** Google names the budget resource (shared or not); the others name the object that holds the budget. */
function resourceKeyOf(object: AdsBudgetObject): string {
  if (object.level === "adSet") {
    return `adSet:${object.key}`
  }
  return object.budgetKey === null
    ? `campaign:${object.key}`
    : `budget:${object.budgetKey}`
}

const basisOf = (
  object: AdsBudgetObject,
  budget: { period: "daily" | "lifetime"; amount: string },
): CountedBudgetBasis => ({
  adAccountKey: object.adAccountKey,
  level: object.level,
  key: object.key,
  period: budget.period,
  amount: budget.amount,
})

/** The budget resource an object holds, or null when it holds none. */
function budgetResourceOf(
  object: AdsBudgetObject,
  now: Date,
  live?: AdsEntityLive,
): Omit<BudgetResource, "contributors"> | null {
  const budget = budgetOf(object, live)
  if (budget === null) {
    return null
  }
  const currency = live?.currency ?? object.currency
  if (currency === null) {
    // A budget whose currency is unknown cannot be judged: it is kept as an unreadable resource, never dropped.
    return {
      network: object.network,
      adAccountKey: object.adAccountKey,
      resourceKey: resourceKeyOf(object),
      currency: UNKNOWN_CURRENCY,
      decimals: 0,
      dailyMinor: null,
      basis: basisOf(object, budget),
    }
  }
  const decimals = live?.decimals ?? metaCurrencyDecimals(currency)
  const daily = dailyEquivalent({
    decimals,
    period: budget.period,
    amount: budget.amount,
    daysLeft: live ? live.daysLeft : wholeDaysLeft(object.endAt, now),
    spent: live ? live.spent : null,
  })
  if (daily.kind === "none") {
    return null
  }
  return {
    network: object.network,
    adAccountKey: object.adAccountKey,
    resourceKey: resourceKeyOf(object),
    currency: currency.toUpperCase(),
    decimals,
    dailyMinor: daily.kind === "ok" ? daily.minor : null,
    basis: basisOf(object, budget),
  }
}

/** Which resources a set of live objects holds: a campaign's own budget, else (campaign switched on, holds none) its switched-on ad sets'. */
function liveResourcesOf(
  objects: readonly AdsBudgetObject[],
  now: Date,
): BudgetResource[] {
  const campaignsWithBudget = new Set(
    objects.flatMap((object) =>
      object.level === "campaign" &&
      (object.dailyBudget !== null || object.lifetimeBudget !== null)
        ? [`${object.network}:${object.adAccountKey}:${object.key}`]
        : [],
    ),
  )
  const liveCampaigns = new Set(
    objects.flatMap((object) =>
      object.level === "campaign"
        ? [`${object.network}:${object.adAccountKey}:${object.key}`]
        : [],
    ),
  )
  return objects.flatMap((object) => {
    if (object.level === "adSet") {
      const parent = `${object.network}:${object.adAccountKey}:${object.campaignKey}`
      // An ad set delivers only under a switched-on campaign that holds no budget of its own.
      if (!liveCampaigns.has(parent) || campaignsWithBudget.has(parent)) {
        return []
      }
    }
    const resource = budgetResourceOf(object, now)
    return resource ? [{ ...resource, contributors: [] }] : []
  })
}

type TargetsRead =
  | {
      kind: "ok"
      resources: BudgetResource[]
      watched: string[]
    }
  | {
      kind: "refused"
      code: GuardRefusalCode
      retryAfterSeconds?: number
      /** For `inventoryUnavailable`: the object was never synced, or it is known but stale or incomplete. */
      inventory?: "missing" | "stale"
    }

const refusalOfLiveRead = (code: string): GuardRefusalCode => {
  if (
    code === "throttled" ||
    code === "permissionMissing" ||
    code === "reconnectRequired"
  ) {
    return code
  }
  return "providerUnavailable"
}

/** Meta: the budget of a target as it is NOW (an edit made in Ads Manager is judged too); other networks: the inventory, which must be recent. */
async function liveBudgetsOf(input: {
  workspaceId: string
  network: ContactActivityAdProvider
  level: Exclude<AdsLevel, "ad">
  targets: readonly AdsBudgetObject[]
}): Promise<
  | { kind: "ok"; live: Map<string, AdsEntityLive> }
  | { kind: "refused"; code: GuardRefusalCode; retryAfterSeconds?: number }
> {
  const live = new Map<string, AdsEntityLive>()
  // Only a network whose live read carries everything the guard judges (days left, spend) is read live; the others are judged on the inventory.
  const adapter = adsAdapterOf(input.network)
  const reader = adapter?.isLiveReadComplete
    ? adapter.readEntityLive
    : undefined
  if (!reader) {
    return { kind: "ok", live }
  }
  for (const target of input.targets) {
    const read = await reader({
      workspaceId: input.workspaceId,
      level: input.level,
      id: target.key,
    })
    if (read.state !== "ok") {
      return {
        kind: "refused",
        code: refusalOfLiveRead(read.code),
        ...(read.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: read.retryAfterSeconds }),
      }
    }
    live.set(target.key, read.live)
  }
  return { kind: "ok", live }
}

/**
 * A network that applies a budget change later (a TikTok daily ad group budget)
 * keeps the old budget in the inventory until then: switching the object on
 * meanwhile would be judged on the old, smaller budget. While one is pending
 * (or the pending state cannot be read) the switch-on is refused, fail closed.
 */
async function pendingBudgetRefusal(input: {
  workspaceId: string
  network: ContactActivityAdProvider
  adSetKeys: readonly string[]
}): Promise<Extract<TargetsRead, { kind: "refused" }> | null> {
  const pendingBudgetOf = adsAdapterOf(input.network)?.pendingBudgetOf
  if (!pendingBudgetOf || input.adSetKeys.length === 0) {
    return null
  }
  const state = await pendingBudgetOf({
    workspaceId: input.workspaceId,
    ids: input.adSetKeys,
  }).catch((): "unreadable" => "unreadable")
  if (state === "none") {
    return null
  }
  return {
    kind: "refused",
    code: state === "pending" ? "tooSoon" : "providerUnavailable",
  }
}

/** The budget resources the call switches on, each with the ids that stand behind it. */
async function newlyOnResourcesOf(input: {
  workspaceId: string
  network: ContactActivityAdProvider
  level: Exclude<AdsLevel, "ad">
  ids: readonly string[]
  now: Date
}): Promise<TargetsRead> {
  const targets = await adsExposureRepository.findBudgetObjects({
    workspaceId: input.workspaceId,
    network: input.network,
    level: input.level,
    keys: input.ids,
  })
  const seen = new Set(targets.map((target) => target.key))
  const evidenceSince = input.now.getTime() - INVENTORY_EVIDENCE_MAX_AGE_MS
  if (
    input.ids.some((id) => !seen.has(id)) ||
    targets.some((target) => !isRecentlySeen(target, evidenceSince))
  ) {
    return {
      kind: "refused",
      code: "inventoryUnavailable",
      inventory: targets.length === 0 ? "missing" : "stale",
    }
  }
  const liveRead = await liveBudgetsOf({
    workspaceId: input.workspaceId,
    network: input.network,
    level: input.level,
    targets,
  })
  if (liveRead.kind === "refused") {
    return liveRead
  }
  const resources: BudgetResource[] = []
  const add = (
    resource: Omit<BudgetResource, "contributors"> | null,
    contributor: string,
  ): void => {
    if (!resource) {
      return
    }
    const known = resources.find(
      (candidate) => identityOf(candidate) === identityOf(resource),
    )
    if (known) {
      known.contributors.push(contributor)
      // Two reads of one shared budget may disagree: the larger counts; one that cannot be read stays unreadable.
      if (known.dailyMinor === null || resource.dailyMinor === null) {
        known.dailyMinor = null
      } else if (resource.dailyMinor > known.dailyMinor) {
        known.dailyMinor = resource.dailyMinor
      }
      return
    }
    resources.push({ ...resource, contributors: [contributor] })
  }
  if (input.level === "campaign") {
    const holdsNoBudget: AdsBudgetObject[] = []
    for (const campaign of targets) {
      const resource = budgetResourceOf(
        campaign,
        input.now,
        liveRead.live.get(campaign.key),
      )
      if (resource) {
        add(resource, campaign.key)
      } else {
        holdsNoBudget.push(campaign)
      }
    }
    // The ad sets of EVERY target campaign: one that holds a budget of its own still turns its switched-on ad sets on, and a budget change pending on one of them is refused (the campaign's budget does not make that safe to judge).
    const allAdSets = await adsExposureRepository.listAdSetsOfCampaigns({
      workspaceId: input.workspaceId,
      network: input.network,
      campaignKeys: targets.map((campaign) => campaign.key),
    })
    const budgetlessKeys = new Set(
      holdsNoBudget.map((campaign) => campaign.key),
    )
    const adSets = allAdSets.filter((adSet) =>
      budgetlessKeys.has(adSet.campaignKey),
    )
    if (adSets.some((adSet) => !isRecentlySeen(adSet, evidenceSince))) {
      return {
        kind: "refused",
        code: "inventoryUnavailable",
        inventory: "stale",
      }
    }
    // The ad sets that turn on with it are read as they are NOW (Meta), like the campaign itself.
    const onAdSets = adSets.filter((adSet) => isOn(input.network, adSet))
    const pendingOfAdSets = await pendingBudgetRefusal({
      workspaceId: input.workspaceId,
      network: input.network,
      adSetKeys: [
        ...targets.map((campaign) => campaign.key),
        ...allAdSets
          .filter((adSet) => isOn(input.network, adSet))
          .map((adSet) => adSet.key),
      ],
    })
    if (pendingOfAdSets) {
      return pendingOfAdSets
    }
    const adSetLive = await liveBudgetsOf({
      workspaceId: input.workspaceId,
      network: input.network,
      level: "adSet",
      targets: onAdSets,
    })
    if (adSetLive.kind === "refused") {
      return adSetLive
    }
    for (const adSet of onAdSets) {
      add(
        budgetResourceOf(adSet, input.now, adSetLive.live.get(adSet.key)),
        adSet.campaignKey,
      )
    }
    return {
      kind: "ok",
      resources,
      watched: [
        ...targets.map((campaign) => campaign.key),
        ...allAdSets
          .filter((adSet) => isOn(input.network, adSet))
          .map((adSet) => adSet.key),
      ],
    }
  }
  const pendingOfTargets = await pendingBudgetRefusal({
    workspaceId: input.workspaceId,
    network: input.network,
    adSetKeys: targets.map((target) => target.key),
  })
  if (pendingOfTargets) {
    return pendingOfTargets
  }
  // An ad set counts its own budget whatever its campaign shows now (a lost answer
  // must not hide that the campaign is on), unless the campaign holds the budget.
  const parents = await adsExposureRepository.findBudgetObjects({
    workspaceId: input.workspaceId,
    network: input.network,
    level: "campaign",
    keys: [...new Set(targets.map((target) => target.campaignKey))],
  })
  if (parents.some((parent) => !isRecentlySeen(parent, evidenceSince))) {
    return {
      kind: "refused",
      code: "inventoryUnavailable",
      inventory: "stale",
    }
  }
  const parentsWithBudget = new Set(
    parents.flatMap((parent) =>
      budgetResourceOf(parent, input.now) ? [parent.key] : [],
    ),
  )
  for (const adSet of targets) {
    if (!parentsWithBudget.has(adSet.campaignKey)) {
      add(
        budgetResourceOf(adSet, input.now, liveRead.live.get(adSet.key)),
        adSet.key,
      )
    }
  }
  return {
    kind: "ok",
    resources,
    watched: [
      ...targets.map((adSet) => adSet.key),
      ...parents.map((parent) => parent.key),
    ],
  }
}

/**
 * Judges an activation and, when it passes, counts its money BEFORE anything is
 * sent (under the workspace's spend lock, so two calls cannot both pass the
 * same ceiling). A refusal applies to the whole call and sends nothing.
 * `ad` objects hold no budget: their parents' money was counted when those were
 * turned on.
 */
export async function guardActivation(input: {
  workspaceId: string
  network: ContactActivityAdProvider
  level: AdsLevel
  ids: readonly string[]
  confirmSpend: boolean
  now?: Date
}): Promise<ActivationGuard> {
  const { workspaceId, network } = input
  if (input.level === "ad" || !ON_CONFIGURED_STATUSES[network]) {
    return { kind: "proceed", counted: [] }
  }
  const now = input.now ?? new Date()
  const newlyOn = await newlyOnResourcesOf({
    workspaceId,
    network,
    level: input.level,
    ids: input.ids,
    now,
  })
  if (newlyOn.kind === "refused") {
    return newlyOn
  }
  const verdict = await judgeAndCount({
    workspaceId,
    resources: newlyOn.resources,
    confirmSpend: input.confirmSpend,
    now,
  })
  return verdict.kind === "proceed"
    ? { ...verdict, watched: newlyOn.watched }
    : verdict
}

/**
 * The ad wizard's publish: the ad set it made holds a daily budget the
 * inventory may not have seen yet. The budget is read live from Meta when the
 * ad set is known there (an edit made after creation is judged); where the
 * network cannot resolve it yet, the wizard's own stored budget stands, and
 * the larger of the two counts. An ad account the inventory does not know has
 * no currency to judge in unless the live read gave one: it passes only when
 * the workspace has no enforced maximum.
 */
export async function guardPublish(input: {
  workspaceId: string
  adAccountKey: string
  /** The Meta campaign the publish also switches on: what it holds (its own budget, or its other ad sets that are on) counts with the wizard's ad set. */
  campaignId: string
  adSetId: string
  dailyMinor: bigint
  confirmSpend: boolean
  now?: Date
}): Promise<ActivationGuard> {
  const accountKey = DIGITS_ONLY.test(input.adAccountKey)
    ? `act_${input.adAccountKey}`
    : input.adAccountKey
  const read = await readPublishedObject(
    input.workspaceId,
    "adSet",
    input.adSetId,
  )
  if (read.kind === "refused") {
    return read
  }
  const inventoryCurrency = await adsExposureRepository.findAccountCurrency({
    workspaceId: input.workspaceId,
    network: "meta",
    accountKey,
  })
  const currency = read.live?.currency ?? inventoryCurrency
  if (currency === null) {
    const rails = await getSpendGuardRails(input.workspaceId)
    return Object.keys(rails.maximums).length === 0
      ? { kind: "proceed", counted: [] }
      : { kind: "refused", code: "inventoryUnavailable" }
  }
  const decimals = read.live?.decimals ?? metaCurrencyDecimals(currency)
  const liveDaily = read.live?.budget
    ? dailyEquivalent({
        decimals,
        period: read.live.budget.period,
        amount: read.live.budget.amount,
        daysLeft: read.live.daysLeft,
        spent: read.live.spent,
      })
    : ({ kind: "none" } as const)
  let dailyMinor: bigint | null = input.dailyMinor
  if (liveDaily.kind === "unverifiable") {
    dailyMinor = null
  } else if (liveDaily.kind === "ok" && liveDaily.minor > dailyMinor) {
    dailyMinor = liveDaily.minor
  }
  const now = input.now ?? new Date()
  const wizardAdSet: BudgetResource = {
    network: "meta",
    adAccountKey: accountKey,
    resourceKey: `adSet:${input.adSetId}`,
    currency: currency.toUpperCase(),
    decimals,
    dailyMinor,
    contributors: [input.adSetId],
  }
  // Publishing switches the whole campaign on: its own budget (campaign budget
  // optimization) or every ad set of it that is on, plus the wizard's ad set.
  const campaign = await newlyOnResourcesOf({
    workspaceId: input.workspaceId,
    network: "meta",
    level: "campaign",
    ids: [input.campaignId],
    now,
  })
  if (campaign.kind === "refused" && campaign.code !== "inventoryUnavailable") {
    return campaign
  }
  const hasMaximum =
    Object.keys((await getSpendGuardRails(input.workspaceId)).maximums).length >
    0
  let resources: BudgetResource[] = []
  if (campaign.kind === "ok") {
    resources = [...campaign.resources]
  } else if (campaign.inventory === "stale") {
    // Known but stale or incomplete: with a maximum set that is no evidence.
    if (hasMaximum) {
      return { kind: "refused", code: "inventoryUnavailable" }
    }
  } else {
    // Never synced: read the campaign as Meta shows it now.
    const live = await readPublishedObject(
      input.workspaceId,
      "campaign",
      input.campaignId,
    )
    if (live.kind === "refused") {
      return live
    }
    if (live.live === null) {
      if (hasMaximum) {
        return { kind: "refused", code: "inventoryUnavailable" }
      }
    } else if (live.live.budget) {
      const daily = dailyEquivalent({
        decimals: live.live.decimals,
        period: live.live.budget.period,
        amount: live.live.budget.amount,
        daysLeft: live.live.daysLeft,
        spent: live.live.spent,
      })
      resources.push({
        network: "meta",
        adAccountKey: accountKey,
        resourceKey: `campaign:${input.campaignId}`,
        currency: live.live.currency.toUpperCase(),
        decimals: live.live.decimals,
        dailyMinor: daily.kind === "ok" ? daily.minor : null,
        contributors: [input.adSetId],
      })
    }
  }
  const holdsBudget = resources.some((resource) =>
    resource.resourceKey.startsWith("campaign:"),
  )
  const known = resources.find(
    (resource) => resource.resourceKey === wizardAdSet.resourceKey,
  )
  if (known) {
    if (known.dailyMinor === null || wizardAdSet.dailyMinor === null) {
      known.dailyMinor = null
    } else if (wizardAdSet.dailyMinor > known.dailyMinor) {
      known.dailyMinor = wizardAdSet.dailyMinor
    }
    known.contributors.push(input.adSetId)
  } else if (!holdsBudget) {
    resources.push(wizardAdSet)
  }
  return await judgeAndCount({
    workspaceId: input.workspaceId,
    resources,
    confirmSpend: input.confirmSpend,
    now,
  })
}

/** What the network says of a published object now; an ad set it cannot resolve yet (just created, not synced) is `live: null`, any other refusal refuses the publish. */
async function readPublishedObject(
  workspaceId: string,
  level: "campaign" | "adSet",
  id: string,
): Promise<
  | { kind: "ok"; live: AdsEntityLive | null }
  | { kind: "refused"; code: GuardRefusalCode }
> {
  const reader = adsAdapterOf("meta")?.readEntityLive
  if (!reader) {
    return { kind: "ok", live: null }
  }
  const read = await reader({ workspaceId, level, id })
  if (read.state === "ok") {
    return { kind: "ok", live: read.live }
  }
  if (
    read.code === "notFound" ||
    read.code === "notConnected" ||
    read.code === "inventoryUnavailable"
  ) {
    return { kind: "ok", live: null }
  }
  return { kind: "refused", code: refusalOfLiveRead(read.code) }
}

/** The workspace's spend guard rails as the judgement reads them (read before the spend lock is taken). */
export const loadGuardSettings = async (
  workspaceId: string,
): Promise<SpendGuardSettings> =>
  guardSettingsOf(await getSpendGuardRails(workspaceId))

/**
 * The verdict on the money a call would commit: reads the baseline (what is
 * switched on, what was committed in the last 24 hours, the 7-day average
 * spend) and judges each currency. Reads only; the caller holds the workspace's
 * spend lock when it will write what it judged.
 */
export async function evaluateExposure(
  client: DatabaseClient,
  input: {
    workspaceId: string
    resources: readonly BudgetResource[]
    /** Read BEFORE the lock was taken: reading it through the global connection while the lock is held could starve the pool. */
    settings: SpendGuardSettings
    now: Date
  },
): Promise<
  | { refused: "aboveMaximum" | "maximumUnverifiable"; warning: false }
  | { refused: null; warning: boolean }
> {
  const { workspaceId, now, settings } = input
  // One after another: they share the transaction's single connection.
  const liveObjects = await adsExposureRepository.listBudgetObjects(
    { workspaceId, onStatuses: ON_CONFIGURED_STATUSES },
    client,
  )
  const window = await adsCommitmentRepository.listWindow(client, {
    workspaceId,
    since: new Date(now.getTime() - COMMITMENT_WINDOW_MS),
  })
  const spent = await adsExposureRepository.sumSpendByCurrency(
    {
      workspaceId,
      since: new Date(now.getTime() - AVERAGE_SPEND_DAYS * DAY_MS),
    },
    client,
  )
  const live = liveResourcesOf(liveObjects, now)
  // A budget whose currency is unknown cannot be held against any maximum: with one set, the call is refused.
  if (
    input.resources.some(
      (resource) => resource.currency === UNKNOWN_CURRENCY,
    ) &&
    Object.keys(settings.maximums).length > 0
  ) {
    return { refused: "maximumUnverifiable", warning: false }
  }
  const currencies = new Set(
    input.resources
      .filter((resource) => resource.currency !== UNKNOWN_CURRENCY)
      .map((resource) => resource.currency),
  )
  let warning = false
  for (const currency of currencies) {
    const decimals = metaCurrencyDecimals(currency)
    const ofCurrency = (resources: readonly BudgetResource[]) =>
      resources.filter((resource) => resource.currency === currency)
    const exposure = (resource: BudgetResource): ExposureResource[] =>
      resource.dailyMinor === null
        ? []
        : [
            {
              identity: identityOf(resource),
              dailyMinor: resource.dailyMinor,
            },
          ]
    const spentRow = spent.find(
      (row) => row.currency.toUpperCase() === currency,
    )
    const verdict = judgeCommittedExposure({
      currency,
      decimals,
      settings,
      live: ofCurrency(live).flatMap(exposure),
      newlyOn: ofCurrency(input.resources).flatMap(exposure),
      window: window
        .filter((row) => row.currency.toUpperCase() === currency)
        .map((row) => ({
          identity: identityOf(row),
          dailyMinor: BigInt(row.dailyMinor),
        })),
      averageDailySpendMinor: spentRow
        ? averageDailyMinor(spentRow.spend, decimals)
        : null,
      hasUnverifiable: ofCurrency(input.resources).some(
        (resource) => resource.dailyMinor === null,
      ),
    })
    if (verdict.refused) {
      return { refused: verdict.refused, warning: false }
    }
    warning ||= verdict.warning
  }
  return { refused: null, warning }
}

/** Judges what a turn-on switches on and, when it passes, counts it before the caller sends (one transaction under the spend lock). */
async function judgeAndCount(input: {
  workspaceId: string
  resources: readonly BudgetResource[]
  confirmSpend: boolean
  now: Date
}): Promise<ActivationGuard> {
  const { workspaceId, now } = input
  const newlyOn = { resources: input.resources }
  const settings = await loadGuardSettings(workspaceId)
  const outcome = await adsCommitmentRepository.withSpendLock(
    workspaceId,
    async (client): Promise<ActivationGuard> => {
      const verdict = await evaluateExposure(client, {
        workspaceId,
        resources: input.resources,
        settings,
        now,
      })
      if (verdict.refused) {
        return { kind: "refused", code: verdict.refused }
      }
      if (verdict.warning && !input.confirmSpend) {
        return { kind: "refused", code: "confirmSpendRequired" }
      }
      const counted = await adsCommitmentRepository.countActivation(
        client,
        newlyOn.resources.flatMap((resource) =>
          resource.dailyMinor === null
            ? []
            : [
                {
                  workspaceId,
                  network: resource.network,
                  adAccountKey: resource.adAccountKey,
                  resourceKey: resource.resourceKey,
                  currency: resource.currency,
                  dailyMinor: resource.dailyMinor.toString(),
                },
              ],
        ),
      )
      return {
        kind: "proceed",
        budgets: input.resources.flatMap((resource) =>
          resource.basis ? [resource.basis] : [],
        ),
        counted: counted.map((change) => ({
          ...change,
          contributors:
            newlyOn.resources.find(
              (resource) =>
                resource.resourceKey === change.resourceKey &&
                resource.adAccountKey === change.adAccountKey &&
                resource.network === change.network,
            )?.contributors ?? [],
        })),
      }
    },
  )
  if (outcome === "workspaceUnavailable") {
    return { kind: "refused", code: "providerUnavailable" }
  }
  return outcome
}

/** The 7-day total of stored spend (decimal text, major units) as a daily average in the currency's smallest unit, rounded up. */
function averageDailyMinor(total: string, decimals: number): bigint {
  const [whole = "0", fraction = ""] = total.split(".")
  const units = BigInt(
    `${whole}${fraction.padEnd(decimals, "0").slice(0, decimals)}`,
  )
  const days = BigInt(AVERAGE_SPEND_DAYS)
  return (units + days - 1n) / days
}

/**
 * After the send: the money of a resource goes back only when EVERY id of the
 * call that stands behind it got a definite refusal (`rejected`). A change that
 * may have been made (`unverified`) or a send whose answer never came keeps its
 * commitment: it over-counts for 24 hours, never the other way.
 */
export async function settleActivation(input: {
  workspaceId: string
  guard: Extract<ActivationGuard, { kind: "proceed" }>
  rows: readonly { id: string; outcome: string }[]
}): Promise<void> {
  const rejected = new Set(
    input.rows.flatMap((row) => (row.outcome === "rejected" ? [row.id] : [])),
  )
  for (const resource of input.guard.counted) {
    if (
      resource.alreadyCounted ||
      resource.contributors.length === 0 ||
      !resource.contributors.every((id) => rejected.has(id))
    ) {
      continue
    }
    try {
      await adsCommitmentRepository.withSpendLock(
        input.workspaceId,
        async (client) => {
          await adsCommitmentRepository.undoActivation(client, {
            workspaceId: input.workspaceId,
            network: resource.network,
            adAccountKey: resource.adAccountKey,
            resourceKey: resource.resourceKey,
            convertedReservation: resource.convertedReservation,
            stamp: resource.stamp,
          })
        },
      )
    } catch (err) {
      logger.error(
        { err, workspaceId: input.workspaceId },
        "Ads activation: commitment not released; it keeps counting for 24 hours",
      )
    }
  }
}

/** The same commitments undone when the request could not be claimed after the guard passed (nothing was sent). */
export async function releaseActivation(input: {
  workspaceId: string
  guard: Extract<ActivationGuard, { kind: "proceed" }>
}): Promise<void> {
  await settleActivation({
    ...input,
    rows: input.guard.counted.flatMap((resource) =>
      resource.contributors.map((id) => ({
        id,
        outcome: "rejected" as const,
      })),
    ),
  })
}

/** A budget as it stands (or would stand) on one object, for the window check of a raise. */
export type RaiseProposal = {
  period: "daily" | "lifetime"
  amount: string
  /** Whole active days left; null when the run has no known end. */
  daysLeft: number | null
  spent: string | null
}

/**
 * A change that can raise what a switched-on object spends per day (a bigger
 * budget, a lifetime budget over a shorter run): judged against the same 24-hour
 * ledger as a turn-on, so raising what is already on cannot get round the
 * enforced maximum. `holder` says whose budget it is: the object's own, or its
 * campaign's (campaign budget optimization).
 */
export type RaiseCheck = {
  workspaceId: string
  network: ContactActivityAdProvider
  level: Exclude<AdsLevel, "ad">
  id: string
  currency: string
  decimals: number
  holder: "self" | "campaign"
  /** The ad account the live read named (`act_...`). */
  adAccountKey: string
  /** The object's own switch as the network said it in the live read of this change; null when it did not say. */
  liveStatus: string | null
  current: RaiseProposal | null
  proposed: RaiseProposal
}

/**
 * The resource a raise puts more money on. Null when it is not a raise, or the
 * object is off. Whether it is on is taken from the network's own answer (the
 * live read of the change), else from a counted ledger row, else from a recent
 * inventory row; when none can say and a maximum is set the raise is refused
 * (`inventoryUnavailable`), never let through unjudged.
 */
async function raiseResourceOf(
  check: RaiseCheck,
  settings: SpendGuardSettings,
): Promise<
  | { kind: "none" }
  | { kind: "refused"; code: "inventoryUnavailable" }
  | { kind: "resource"; resource: BudgetResource }
> {
  if (!ON_CONFIGURED_STATUSES[check.network]) {
    return { kind: "none" }
  }
  const dailyOf = (proposal: RaiseProposal) =>
    dailyEquivalent({ decimals: check.decimals, ...proposal })
  const proposed = dailyOf(check.proposed)
  const current: DailyEquivalent = check.current
    ? dailyOf(check.current)
    : { kind: "none" }
  if (
    proposed.kind === "none" ||
    (proposed.kind === "ok" &&
      current.kind === "ok" &&
      proposed.minor <= current.minor)
  ) {
    return { kind: "none" }
  }
  const [object] = await adsExposureRepository.findBudgetObjects({
    workspaceId: check.workspaceId,
    network: check.network,
    level: check.level,
    keys: [check.id],
  })
  const ownKey = `${check.level === "campaign" ? "campaign" : "adSet"}:${check.id}`
  let resourceKey: string | null = ownKey
  if (check.holder === "campaign") {
    resourceKey = object ? `campaign:${object.campaignKey}` : null
  }
  const limited = maximumOf(settings, check.currency, check.decimals) !== "none"
  const unavailable = limited
    ? ({ kind: "refused", code: "inventoryUnavailable" } as const)
    : ({ kind: "none" } as const)
  if (resourceKey === null) {
    return unavailable
  }
  const isRecent =
    object !== undefined &&
    isRecentlySeen(object, Date.now() - INVENTORY_EVIDENCE_MAX_AGE_MS)
  let isOnNow: boolean | null = null
  if (check.liveStatus !== null) {
    isOnNow = (ON_CONFIGURED_STATUSES[check.network] ?? []).includes(
      check.liveStatus,
    )
  } else if (
    await adsCommitmentRepository.hasCounted({
      workspaceId: check.workspaceId,
      network: check.network,
      adAccountKey: check.adAccountKey,
      resourceKey: ownKey,
    })
  ) {
    isOnNow = true
  } else if (object && isRecent) {
    isOnNow = isOn(check.network, object)
  }
  if (isOnNow === null) {
    return unavailable
  }
  if (!isOnNow) {
    return { kind: "none" }
  }
  return {
    kind: "resource",
    resource: {
      network: check.network,
      adAccountKey: check.adAccountKey,
      resourceKey,
      currency: check.currency.toUpperCase(),
      decimals: check.decimals,
      dailyMinor: proposed.kind === "ok" ? proposed.minor : null,
      contributors: [check.id],
    },
  }
}

/** The refusal a raise earns from the 24-hour ledger (read only: the preview and the apply both ask it). */
export async function checkRaise(
  check: RaiseCheck,
  now: Date = new Date(),
): Promise<EntityChangeCode | null> {
  const settings = await loadGuardSettings(check.workspaceId)
  const found = await raiseResourceOf(check, settings)
  if (found.kind === "refused") {
    return found.code
  }
  if (found.kind === "none") {
    return null
  }
  const { resource } = found
  const outcome = await adsCommitmentRepository.withSpendLock(
    check.workspaceId,
    (client) =>
      evaluateExposure(client, {
        workspaceId: check.workspaceId,
        resources: [resource],
        settings,
        now,
      }),
  )
  if (outcome === "workspaceUnavailable") {
    return "providerUnavailable"
  }
  return outcome.refused
}

/**
 * The apply side of a raise: judged again under the workspace's spend lock and,
 * when it passes, counted (the larger amount stands) BEFORE the change is sent.
 * Settle with `settleActivation` once the write is answered.
 */
export async function countRaise(
  check: RaiseCheck,
  now: Date = new Date(),
): Promise<
  | { kind: "refused"; code: EntityChangeCode }
  | { kind: "counted"; guard: Extract<ActivationGuard, { kind: "proceed" }> }
> {
  const settings = await loadGuardSettings(check.workspaceId)
  const found = await raiseResourceOf(check, settings)
  if (found.kind === "refused") {
    return found
  }
  if (found.kind === "none") {
    return { kind: "counted", guard: { kind: "proceed", counted: [] } }
  }
  const { resource } = found
  const outcome = await adsCommitmentRepository.withSpendLock(
    check.workspaceId,
    async (client) => {
      const verdict = await evaluateExposure(client, {
        workspaceId: check.workspaceId,
        resources: [resource],
        settings,
        now,
      })
      if (verdict.refused) {
        return { kind: "refused", code: verdict.refused } as const
      }
      const [counted] = await adsCommitmentRepository.countActivation(client, [
        {
          workspaceId: check.workspaceId,
          network: resource.network,
          adAccountKey: resource.adAccountKey,
          resourceKey: resource.resourceKey,
          currency: resource.currency,
          dailyMinor: (resource.dailyMinor ?? 0n).toString(),
        },
      ])
      return {
        kind: "counted",
        guard: {
          kind: "proceed",
          counted: counted ? [{ ...counted, contributors: [check.id] }] : [],
        },
      } as const
    },
  )
  return outcome === "workspaceUnavailable"
    ? { kind: "refused", code: "providerUnavailable" }
    : outcome
}
