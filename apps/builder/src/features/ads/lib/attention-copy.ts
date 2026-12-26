import type {
  AttentionItem,
  AttentionSubjectLevel,
} from "@chatbotx.io/business/ads-attention/schema"
import type {
  AdsAttentionKind,
  AdvertisingNetwork,
} from "@chatbotx.io/database/partials"
import type { StatusTone } from "@/features/integration-google-ads/lib/status"

/**
 * How each kind shows: its order on the card (most urgent first), the tone of
 * its badge and the sentence said when the item's `reasonCode` has no sentence
 * of its own. The label is the webhook condition's word for the kind, so the
 * same problem reads the same on every screen.
 */
export const ATTENTION_KINDS = {
  reconnect: {
    severity: 0,
    tone: "danger",
    labelKey: "webhooks.adsAttention.kinds.reconnect",
    reasonKey: "ads.attention.reasons.reconnect",
  },
  accountUnavailable: {
    severity: 1,
    tone: "danger",
    labelKey: "webhooks.adsAttention.kinds.accountUnavailable",
    reasonKey: "ads.attention.reasons.accountUnavailable",
  },
  paymentBlocker: {
    severity: 2,
    tone: "danger",
    labelKey: "webhooks.adsAttention.kinds.paymentBlocker",
    reasonKey: "ads.attention.reasons.paymentBlocker",
  },
  billingWarning: {
    severity: 3,
    tone: "warning",
    labelKey: "webhooks.adsAttention.kinds.billingWarning",
    reasonKey: "ads.attention.reasons.billingWarning",
  },
  rejected: {
    severity: 4,
    tone: "danger",
    labelKey: "webhooks.adsAttention.kinds.rejected",
    reasonKey: "ads.attention.reasons.rejected",
  },
  deliveryIssue: {
    severity: 5,
    tone: "warning",
    labelKey: "webhooks.adsAttention.kinds.deliveryIssue",
    reasonKey: "ads.attention.reasons.deliveryIssue",
  },
  syncFailing: {
    severity: 6,
    tone: "warning",
    labelKey: "webhooks.adsAttention.kinds.syncFailing",
    reasonKey: "ads.attention.reasons.syncFailing",
  },
} as const satisfies Record<
  AdsAttentionKind,
  {
    severity: number
    tone: Extract<StatusTone, "danger" | "warning">
    labelKey: string
    reasonKey: string
  }
>

/**
 * A sentence for the account `reasonCode`s the writers store (Meta
 * `account_status`, Google `CustomerStatus`, our billing hold and payment
 * codes). Any other code falls back to its kind's sentence: nothing is guessed.
 */
const REASON_KEYS_BY_KIND: Partial<
  Record<AdsAttentionKind, Readonly<Record<string, string>>>
> = {
  accountUnavailable: {
    "2": "ads.attention.reasons.metaDisabled",
    "7": "ads.attention.reasons.metaRiskReview",
    "100": "ads.attention.reasons.closing",
    "101": "ads.attention.reasons.closed",
    CLOSED: "ads.attention.reasons.closed",
    SUSPENDED: "ads.attention.reasons.googleSuspended",
    CANCELED: "ads.attention.reasons.canceled",
  },
  billingWarning: {
    "3": "ads.attention.reasons.unsettled",
    "8": "ads.attention.reasons.pendingSettlement",
    "9": "ads.attention.reasons.gracePeriod",
    adsPendingBilling: "ads.attention.reasons.adsPendingBilling",
  },
}

/** The translation key of the sentence that says why the item is open. */
export function attentionReasonKey(
  item: Pick<AttentionItem, "kind" | "reasonCode">,
): string {
  const byCode = item.reasonCode
    ? REASON_KEYS_BY_KIND[item.kind]?.[item.reasonCode]
    : undefined
  return byCode ?? ATTENTION_KINDS[item.kind].reasonKey
}

const LEVEL_KEYS = {
  account: "ads.attention.levels.account",
  campaign: "ads.attention.levels.campaign",
  adSet: "ads.attention.levels.adSet",
  ad: "ads.attention.levels.ad",
} as const satisfies Record<AttentionSubjectLevel, string>

/** The word for what the item is about; Google calls an ad set an ad group. */
export const attentionLevelKey = (
  level: AttentionSubjectLevel,
  network: AdvertisingNetwork,
): string =>
  level === "adSet" && network === "google"
    ? "ads.attention.levels.adGroup"
    : LEVEL_KEYS[level]

/** Most urgent kind first, then the newest. A new array; the API's order is kept within a tie. */
export const sortBySeverity = (
  items: readonly AttentionItem[],
): AttentionItem[] =>
  items.toSorted(
    (left, right) =>
      ATTENTION_KINDS[left.kind].severity -
        ATTENTION_KINDS[right.kind].severity ||
      Date.parse(right.openedAt) - Date.parse(left.openedAt),
  )

/** The account-level kinds a banner shows on the Ads pages. */
export const BANNER_KINDS = [
  "reconnect",
  "accountUnavailable",
  "paymentBlocker",
  "billingWarning",
] as const satisfies readonly AdsAttentionKind[]

/** A banner with one of these stays until the problem is fixed: the seller cannot hide it. */
const UNDISMISSABLE_KINDS: ReadonlySet<AdsAttentionKind> = new Set([
  "reconnect",
  "accountUnavailable",
])

export type AccountBanner = {
  key: string
  network: AdvertisingNetwork
  adAccountId: string
  adAccountName: string | null
  /** Most urgent first. */
  items: AttentionItem[]
  isDismissable: boolean
  /** Changes when any of its items opens again, so a hidden banner comes back for a new problem. */
  dismissKey: string
}

/** One banner per ad account, in the order of its most urgent item. */
export function groupAccountBanners(
  items: readonly AttentionItem[],
): AccountBanner[] {
  const banners = new Map<string, AttentionItem[]>()
  for (const item of sortBySeverity(items)) {
    const key = `${item.network}:${item.adAccountId}`
    banners.set(key, [...(banners.get(key) ?? []), item])
  }
  return [...banners].map(([key, accountItems]) => {
    const [first] = accountItems as [AttentionItem, ...AttentionItem[]]
    return {
      key,
      network: first.network,
      adAccountId: first.adAccountId,
      adAccountName:
        accountItems.find((item) => item.adAccountName !== null)
          ?.adAccountName ?? null,
      items: accountItems,
      isDismissable: accountItems.every(
        (item) => !UNDISMISSABLE_KINDS.has(item.kind),
      ),
      dismissKey: `${key}:${accountItems
        .map((item) => item.episodeId)
        .toSorted()
        .join(",")}`,
    }
  })
}

/** Where "Reconnect" leads: the Connections page, whose card of each network holds its own reconnect flow. */
export const adsConnectionsPath = (workspaceId: string): string =>
  `/space/${workspaceId}/ads/connections`

/** "Reconnect" leads to Connections, for a member who manages Ads; null hides it. */
export const reconnectHrefFor = (
  workspaceId: string,
  canManage: boolean,
): string | null => (canManage ? adsConnectionsPath(workspaceId) : null)
