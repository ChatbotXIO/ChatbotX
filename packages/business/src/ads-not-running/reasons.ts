import type { AdvertisingNetwork } from "@chatbotx.io/database/partials"
import type { TreeEntityRow } from "@chatbotx.io/database/repositories"
import type { SyncHealthState } from "../ads-sync/schema"
import type {
  NotRunningReason,
  NotRunningReasonCode,
  NotRunningSeverity,
  NotRunningSourceLevel,
} from "./schema"

/**
 * The reasons an object is not running, from what a sync stored about it, the
 * objects above it and its ad account: no network call, no guess. A network
 * word is only read where its documentation says what it means (Meta
 * `effective_status`, Google `primary_status` and its reason enums, TikTok
 * `secondary_status`); anything else is not turned into a reason.
 *
 * Not stored, so never claimed: whether a budget is used up on Meta and Google
 * (only TikTok says so in a status word), and the learning phase on Meta
 * (`learning_stage_info`) and TikTok (no flag read).
 */

export type ExplainNode = Pick<
  TreeEntityRow,
  | "level"
  | "name"
  | "status"
  | "configuredStatus"
  | "effectiveStatus"
  | "providerStatus"
  | "statusReasons"
  | "reviewStatus"
  | "tombstonedAt"
  | "settings"
>

export type ExplainAccount = {
  name: string | null
  lifecycle: TreeEntityRow["account"]["lifecycle"]
  status: TreeEntityRow["account"]["status"]
  providerStatus: string | null
}

export type ExplainInput = {
  network: AdvertisingNetwork
  now: Date
  /** The object asked about. */
  node: ExplainNode
  /** The campaign and ad set above it, top first (the ones a sync still holds). */
  ancestors: readonly ExplainNode[]
  account: ExplainAccount
  /** Health of the account's inventory sync, null when it has no sync state. */
  syncHealth: SyncHealthState | null
}

/** Display order of the groups: the answer a seller needs first. */
const RANK = {
  gone: 0,
  switches: 1,
  review: 2,
  account: 3,
  schedule: 4,
  budget: 5,
  note: 6,
  copy: 7,
} as const
type Rank = (typeof RANK)[keyof typeof RANK]

type Ranked = { rank: Rank; order: number; reason: NotRunningReason }

const SEVERITY: Record<NotRunningReasonCode, NotRunningSeverity> = {
  deleted: "blocking",
  archived: "blocking",
  unlisted: "warning",
  switchedOff: "blocking",
  pausedAbove: "blocking",
  childrenOff: "blocking",
  rejected: "blocking",
  inReview: "blocking",
  partlyApproved: "warning",
  hasIssues: "warning",
  billingInfoMissing: "blocking",
  accountDisabled: "blocking",
  accountClosed: "blocking",
  accessLost: "warning",
  balanceTooLow: "blocking",
  notStarted: "blocking",
  ended: "blocking",
  budgetUsedUp: "blocking",
  learning: "info",
  budgetLimited: "info",
  syncStale: "warning",
  noStoredDetail: "warning",
}

const SWITCHED_OFF: Record<AdvertisingNetwork, string> = {
  meta: "PAUSED",
  google: "PAUSED",
  tiktok: "DISABLE",
}

/** The own on/off switch of the object (not what a parent forces on it). */
const isOwnSwitchOff = (network: AdvertisingNetwork, node: ExplainNode) =>
  node.configuredStatus === SWITCHED_OFF[network]

/**
 * TikTok `secondary_status` words that say a budget is used up (v1.3
 * enumerations), with the object whose budget it is: an ad has no budget, its
 * word means its ad group's.
 */
const TIKTOK_BUDGET_USED_UP: Readonly<
  Record<string, NotRunningSourceLevel | undefined>
> = {
  ADGROUP_STATUS_BUDGET_EXCEED: "adSet",
  AD_STATUS_BUDGET_EXCEED: "adSet",
  CAMPAIGN_STATUS_BUDGET_EXCEED: "campaign",
  ADGROUP_STATUS_CAMPAIGN_EXCEED: "campaign",
  AD_STATUS_CAMPAIGN_EXCEED: "campaign",
}
const TIKTOK_BALANCE_TOO_LOW: ReadonlySet<string> = new Set([
  "ADGROUP_STATUS_BALANCE_EXCEED",
  "AD_STATUS_BALANCE_EXCEED",
])
const TIKTOK_PARTLY_APPROVED: ReadonlySet<string> = new Set([
  "ADGROUP_STATUS_REVIEW_PARTIALLY_APPROVED",
  "AD_STATUS_REVIEW_PARTIALLY_APPROVED",
])
/** Part of the review passed and the rest is not delivering. */
const TIKTOK_PARTIAL_NO_DELIVERY: ReadonlySet<string> = new Set([
  "ADGROUP_STATUS_PARTIAL_AUDIT_NO_DELIVERY",
  "AD_STATUS_PARTIAL_AUDIT_NO_DELIVERY",
  "AD_STATUS_ADGROUP_PARTIAL_AUDIT_NO_DELIVERY",
])
/** Words that say a campaign or ad group above switched this object off. */
const INHERITED_SWITCH_OFF: Record<AdvertisingNetwork, ReadonlySet<string>> = {
  meta: new Set(["CAMPAIGN_PAUSED", "ADSET_PAUSED"]),
  google: new Set(["CAMPAIGN_PAUSED", "AD_GROUP_PAUSED"]),
  tiktok: new Set([
    "ADGROUP_STATUS_CAMPAIGN_DISABLE",
    "AD_STATUS_ADGROUP_DISABLE",
    "AD_STATUS_CAMPAIGN_DISABLE",
  ]),
}
const GOOGLE_PARTLY_APPROVED: ReadonlySet<string> = new Set([
  "APPROVED_LIMITED",
  "AREA_OF_INTEREST_ONLY",
])
/** Google primary-status reasons (CampaignPrimaryStatusReason and the ad group and ad enums) read here. */
const GOOGLE_CHILDREN_OFF: ReadonlySet<string> = new Set([
  "AD_GROUPS_PAUSED",
  "AD_GROUP_ADS_PAUSED",
])

const sourceOf = (
  level: NotRunningSourceLevel,
  node: { name: string | null },
) => ({ level, name: node.name })

const makeReason = (
  code: NotRunningReasonCode,
  source: NotRunningReason["source"],
  extra: Partial<
    Pick<NotRunningReason, "date" | "syncHealth" | "severity">
  > = {},
): NotRunningReason => ({
  code,
  severity: extra.severity ?? SEVERITY[code],
  source,
  date: extra.date ?? null,
  syncHealth: extra.syncHealth ?? null,
})

/** TikTok's first review (`*_STATUS_AUDIT`) holds delivery; a review of a change (re-audit) delivers, so it is only a note. */
const TIKTOK_FIRST_REVIEW: ReadonlySet<string> = new Set([
  "ADGROUP_STATUS_AUDIT",
  "AD_STATUS_AUDIT",
])

/**
 * Whether the review state is documented to hold delivery. Meta: ads in review do not deliver. Google: the
 * review-process word is not stored (an ad under appeal may serve), so it is a note. TikTok: only the first review.
 */
const isReviewStopping = (network: AdvertisingNetwork, effective: string) =>
  network === "meta" ||
  (network === "tiktok" && TIKTOK_FIRST_REVIEW.has(effective))

/** Google `NOT_ELIGIBLE` and TikTok's partial-audit-no-delivery words say it does not serve, whatever else the status says. */
const isNotServing = (network: AdvertisingNetwork, node: ExplainNode) =>
  (network === "google" && node.providerStatus === "NOT_ELIGIBLE") ||
  (network === "tiktok" &&
    TIKTOK_PARTIAL_NO_DELIVERY.has(node.effectiveStatus ?? ""))

const isPartlyApproved = (network: AdvertisingNetwork, node: ExplainNode) =>
  (network === "google" &&
    GOOGLE_PARTLY_APPROVED.has(node.reviewStatus ?? "")) ||
  (network === "tiktok" &&
    TIKTOK_PARTLY_APPROVED.has(node.effectiveStatus ?? ""))

/** The reasons about one node's own state. `isSelf` adds the notes that belong to the asked object only. */
function reasonsOfNode(
  network: AdvertisingNetwork,
  node: ExplainNode,
  now: Date,
  isSelf: boolean,
): Ranked[] {
  const out: Ranked[] = []
  const source = sourceOf(node.level, node)
  const add = (
    rank: Rank,
    code: NotRunningReasonCode,
    extra: Parameters<typeof makeReason>[2] = {},
    reasonSource: NotRunningReason["source"] = source,
  ) =>
    out.push({ rank, order: 0, reason: makeReason(code, reasonSource, extra) })

  if (node.status === "deleted") {
    add(RANK.gone, "deleted")
    return out
  }
  if (node.status === "archived") {
    add(RANK.gone, "archived")
    return out
  }
  if (node.tombstonedAt !== null) {
    add(RANK.gone, "unlisted")
  }
  if (isOwnSwitchOff(network, node)) {
    add(RANK.switches, "switchedOff")
  }
  const effective = node.effectiveStatus ?? ""
  const provider = node.providerStatus ?? ""
  if (node.status === "rejected") {
    add(RANK.review, "rejected")
  } else if (node.status === "inReview") {
    // Google keeps the approval verdict, not the review-process word: an ad under appeal may still serve.
    add(RANK.review, "inReview", {
      severity: isReviewStopping(network, effective) ? "blocking" : "warning",
    })
  }
  if (network === "meta" && effective === "PENDING_BILLING_INFO") {
    add(RANK.review, "billingInfoMissing")
  } else if (node.status === "withIssues" || isNotServing(network, node)) {
    const isNamedElsewhere =
      TIKTOK_BUDGET_USED_UP[effective] !== undefined ||
      TIKTOK_BALANCE_TOO_LOW.has(effective)
    // Google `NOT_ELIGIBLE` and TikTok's partial-audit-no-delivery words say it does not serve; `LIMITED`
    // and `MISCONFIGURED` do not. Whether it serves is decided apart from how much of the review passed.
    if (isNotServing(network, node)) {
      add(RANK.review, "hasIssues", { severity: "blocking" })
    } else if (!(isNamedElsewhere || isPartlyApproved(network, node))) {
      add(RANK.review, "hasIssues")
    }
  }
  if (isPartlyApproved(network, node)) {
    add(RANK.review, "partlyApproved")
  }
  if (network === "tiktok") {
    const budgetLevel = TIKTOK_BUDGET_USED_UP[effective]
    if (budgetLevel !== undefined) {
      add(RANK.budget, "budgetUsedUp", {}, { level: budgetLevel, name: null })
    }
    if (TIKTOK_BALANCE_TOO_LOW.has(effective)) {
      add(RANK.account, "balanceTooLow", {}, { level: "account", name: null })
    }
  }
  out.push(...scheduleReasons(network, node, now))
  if (isSelf && network === "google") {
    if (node.statusReasons.some((reason) => GOOGLE_CHILDREN_OFF.has(reason))) {
      add(RANK.switches, "childrenOff")
    }
    if (
      provider === "LEARNING" ||
      node.statusReasons.includes("BIDDING_STRATEGY_LEARNING")
    ) {
      add(RANK.note, "learning")
    }
    if (node.statusReasons.includes("BUDGET_CONSTRAINED")) {
      add(RANK.note, "budgetLimited")
    }
  }
  return out
}

/**
 * Not started / ended, from the stored dates; a Google campaign without the
 * date falls back to its own documented reason (`CAMPAIGN_PENDING` /
 * `CAMPAIGN_ENDED`, primary status `ENDED`). `PENDING` alone is not read: an ad
 * group or ad is `PENDING` while its ads are in review.
 */
function scheduleReasons(
  network: AdvertisingNetwork,
  node: ExplainNode,
  now: Date,
): Ranked[] {
  const source = sourceOf(node.level, node)
  const item = (code: "notStarted" | "ended", date: Date | null): Ranked => ({
    rank: RANK.schedule,
    order: 0,
    reason: makeReason(code, source, { date: date?.toISOString() ?? null }),
  })
  const startAt = node.settings?.startAt ?? null
  const endAt = node.settings?.endAt ?? null
  if (startAt !== null && startAt.getTime() > now.getTime()) {
    return [item("notStarted", startAt)]
  }
  if (endAt !== null && endAt.getTime() <= now.getTime()) {
    return [item("ended", endAt)]
  }
  if (network === "google" && node.level === "campaign") {
    if (startAt === null && node.statusReasons.includes("CAMPAIGN_PENDING")) {
      return [item("notStarted", null)]
    }
    if (
      endAt === null &&
      (node.providerStatus === "ENDED" ||
        node.statusReasons.includes("CAMPAIGN_ENDED"))
    ) {
      return [item("ended", null)]
    }
  }
  return []
}

function accountReasons(account: ExplainAccount): Ranked[] {
  const source = { level: "account" as const, name: account.name }
  const make = (code: NotRunningReasonCode): Ranked => ({
    rank: RANK.account,
    order: 0,
    reason: makeReason(code, source),
  })
  const out: Ranked[] = []
  if (account.lifecycle === "accessLost") {
    out.push(make("accessLost"))
  }
  switch (account.status) {
    case "disabled":
      out.push(make("accountDisabled"))
      break
    case "closed":
      out.push(make("accountClosed"))
      break
    case "withIssues":
      out.push(make("hasIssues"))
      break
    case "inReview":
      out.push(make("inReview"))
      break
    case "rejected":
      out.push(make("rejected"))
      break
    default:
      break
  }
  return out
}

/** Health states that mean the copy may be behind the network. */
const STALE_HEALTH: ReadonlySet<SyncHealthState> = new Set([
  "delayed",
  "failing",
  "incomplete",
  "notSynced",
  "waiting",
])

const isGone = (reason: NotRunningReason) =>
  reason.code === "deleted" || reason.code === "archived"

export function explainNotRunning(input: ExplainInput): {
  verdict: "notDelivering" | "noReasonFound"
  reasons: NotRunningReason[]
} {
  const { network, node, ancestors, account, now } = input
  // Nearest object first among the ones above: an ad set before its campaign.
  const above = [...ancestors].reverse()
  const aboveRanked = above.flatMap((ancestor, index) =>
    reasonsOfNode(network, ancestor, now, false).map((item) => ({
      ...item,
      order: index + 1,
    })),
  )
  const isDeletedAbove = aboveRanked.some(
    (item) => item.reason.code === "deleted",
  )
  const isArchivedAbove = aboveRanked.some(
    (item) => item.reason.code === "archived",
  )
  // A removal an ancestor shows is that ancestor's: the network marks its children removed too.
  // An archived ancestor does not hide the object's own deletion.
  const selfRanked = reasonsOfNode(network, node, now, true).filter(
    (item) =>
      !(
        isGone(item.reason) &&
        (isDeletedAbove || (isArchivedAbove && item.reason.code === "archived"))
      ),
  )
  const ranked: Ranked[] = [
    ...selfRanked,
    ...aboveRanked,
    ...accountReasons(account),
  ]
  const isPaused = node.status === "paused" && !isOwnSwitchOff(network, node)
  const hasSwitchAbove = ranked.some(
    (item) => item.reason.code === "switchedOff" && item.order > 0,
  )
  const effective = node.effectiveStatus ?? ""
  const isSaidSwitchedAbove =
    INHERITED_SWITCH_OFF[network].has(effective) ||
    node.statusReasons.some((reason) =>
      INHERITED_SWITCH_OFF[network].has(reason),
    )
  if (isPaused && !hasSwitchAbove && isSaidSwitchedAbove) {
    ranked.push({
      rank: RANK.switches,
      order: 1,
      reason: makeReason("pausedAbove", sourceOf(node.level, node)),
    })
  }
  if (
    input.syncHealth !== null &&
    STALE_HEALTH.has(input.syncHealth) &&
    account.lifecycle !== "accessLost"
  ) {
    ranked.push({
      rank: RANK.copy,
      order: 0,
      reason: makeReason("syncStale", null, { syncHealth: input.syncHealth }),
    })
  }
  const isRemoved = ranked.some((item) => item.reason.code === "deleted")
  const seen = new Set<string>()
  const reasons = ranked
    .filter(
      (item) =>
        !isRemoved || item.rank === RANK.gone || item.rank === RANK.copy,
    )
    .sort((left, right) => left.rank - right.rank || left.order - right.order)
    .map((item) => item.reason)
    // The same cause about the same object shown by two levels is one reason.
    .filter((reason) => {
      const key = `${reason.code}|${reason.source?.level}|${reason.source?.name}|${reason.date}`
      return seen.has(key) ? false : Boolean(seen.add(key))
    })
  const isBlocked = reasons.some((reason) => reason.severity === "blocking")
  // A state we do not read (`other`, or paused with no switch we can find) and nothing else found: say so.
  const isUnexplained =
    (node.status === "other" || isPaused) &&
    !isBlocked &&
    reasons.every(
      (reason) => reason.severity !== "warning" || reason.code === "syncStale",
    )
  if (isUnexplained) {
    reasons.push(makeReason("noStoredDetail", null))
  }
  return {
    verdict: isBlocked ? "notDelivering" : "noReasonFound",
    reasons,
  }
}
