import type { MetaAccountActivity } from "@chatbotx.io/integration-facebook-ads"
import type { GoogleAdsChangeEventRow } from "@chatbotx.io/integration-google-ads"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import { getZoneOffsetMs } from "../ads-sync/change-feed/change-window"
import type {
  NetworkChange,
  NetworkChangeKind,
  NetworkToolKind,
} from "./schema"

/**
 * What the networks report, turned into one shape. Pure: no I/O. A kind is a
 * label of ours (translated by the client); the network's own code travels
 * only in `vendorType`, for a tooltip. An event we have no label for is
 * `other`, never a guess.
 */

/** A network event with what correlation needs and the response must not carry. */
export type NetworkEventDraft = {
  event: NetworkChange
  /** False when the event provably was not made through an API (a person in the network's own screen). */
  mayBeOurs: boolean
}

const AD_SET_NAME = /ad_set|adset/
const AD_NAME = /(^|_)ad(_|$)/

const META_RULES: ReadonlyArray<readonly [RegExp, NetworkChangeKind]> = [
  [/^ad_review_approved$/, "reviewApproved"],
  [/^ad_review_declined$/, "reviewDeclined"],
  [
    /agency_fee|billing|funding|payment|chargeback|refund|spend_limit|spending_limit/,
    "billing",
  ],
  [/(^|_)audience(_|$)/, "audience"],
  [/^create_(campaign|ad_set|ad)(_|$)/, "created"],
  [/_run_status/, "status"],
  [/budget|spend_cap|min_spend_target/, "budget"],
  [/_name$/, "name"],
  [/duration|schedule|ad_scheduling|campaign_ended/, "schedule"],
  [/bid/, "bid"],
  [/target_spec|targets_spec|ad_keywords/, "targeting"],
  [/creative|images/, "creative"],
  [/^ad_account_/, "account"],
]

export function metaKindOf(eventType: string | null): NetworkChangeKind {
  if (!eventType) {
    return "other"
  }
  const type = eventType.toLowerCase()
  return META_RULES.find(([pattern]) => pattern.test(type))?.[1] ?? "other"
}

/** The object's level from Meta's `object_type`, else from the event's own name; null for an account-level event. */
export function metaLevelOf(
  objectType: string | null,
  eventType: string | null,
): AdsLevel | null {
  const type = (objectType ?? "").toUpperCase().replaceAll(/[^A-Z]/g, "")
  if (type.includes("CAMPAIGN")) {
    return "campaign"
  }
  if (type.includes("ADSET") || type.includes("ADGROUP")) {
    return "adSet"
  }
  if (type === "AD") {
    return "ad"
  }
  if (type !== "") {
    return null
  }
  const name = (eventType ?? "").toLowerCase()
  if (name.includes("campaign")) {
    return "campaign"
  }
  if (AD_SET_NAME.test(name)) {
    return "adSet"
  }
  return AD_NAME.test(name) ? "ad" : null
}

/**
 * Meta sends no event id: the identity is a hash of what it sent, so the same
 * event has the same key on every call. Two events that agree on every field
 * to the second share a key (they are one line then).
 */
export async function metaEventKeyOf(
  adAccountId: string,
  activity: MetaAccountActivity,
): Promise<string> {
  const hash = await sha256Hex(
    JSON.stringify([
      adAccountId,
      activity.eventTime,
      activity.eventType,
      activity.objectId,
      activity.actorId,
      activity.rawExtraData,
    ]),
  )
  return `meta:${hash.slice(0, 32)}`
}

export async function metaEventOf(
  adAccountId: string,
  activity: MetaAccountActivity,
): Promise<NetworkEventDraft | null> {
  const occurred = new Date(activity.eventTime)
  if (Number.isNaN(occurred.getTime())) {
    return null
  }
  const level = metaLevelOf(activity.objectType, activity.eventType)
  return {
    // Meta names an application, not a way of working: any of its events may be ours.
    mayBeOurs: true,
    event: {
      eventKey: await metaEventKeyOf(adAccountId, activity),
      occurredAt: occurred.toISOString(),
      network: "meta",
      adAccountId,
      level,
      objectId: level === null ? null : activity.objectId,
      objectName: level === null ? null : activity.objectName,
      kinds: [metaKindOf(activity.eventType)],
      vendorType: activity.eventType,
      tool: { kind: "other", name: activity.applicationName },
      actor: activity.actorName ? { name: activity.actorName } : null,
      origin: "unknown",
      possibleRelatedChangeIds: [],
    },
  }
}

// ── Google ──────────────────────────────────────────────────────────────────

const TOOL_OF_CLIENT_TYPE: Readonly<Record<string, NetworkToolKind>> = {
  GOOGLE_ADS_WEB_CLIENT: "web",
  GOOGLE_ADS_API: "api",
  GOOGLE_ADS_MOBILE_APP: "mobile",
  GOOGLE_ADS_SCRIPTS: "script",
  GOOGLE_ADS_AUTOMATED_RULE: "rule",
  GOOGLE_ADS_BULK_UPLOAD: "bulk",
  GOOGLE_ADS_RECOMMENDATIONS: "recommendation",
  GOOGLE_ADS_RECOMMENDATIONS_SUBSCRIPTION: "recommendation",
}

/** Field paths as Google sends them (`campaign_budget`, `campaignBudget`) compared in one form. */
const flat = (path: string): string => path.replaceAll("_", "").toLowerCase()

const GOOGLE_FIELD_RULES: ReadonlyArray<readonly [RegExp, NetworkChangeKind]> =
  [
    [/status$/, "status"],
    [/amountmicros|campaignbudget$|^budget/, "budget"],
    [/(^|\.)name$/, "name"],
    [/startdate|enddate|starttime|endtime|adschedule|schedule/, "schedule"],
    [/bid|cpc|cpa|roas|biddingstrategy/, "bid"],
    [/keyword|audience|location|targeting|criterion|geotarget/, "targeting"],
    [/ad$|^ad\.|headline|description|finalurls|image|asset/, "creative"],
  ]

/** Every kind an update touched, in the order of the rules (one event may change a name and a status). */
export function googleKindsOf(
  operation: string | null,
  resourceType: string,
  changedFields: readonly string[],
): [NetworkChangeKind, ...NetworkChangeKind[]] {
  if (operation === "CREATE") {
    return ["created"]
  }
  if (operation === "REMOVE") {
    return ["deleted"]
  }
  const fields = changedFields.map(flat)
  const [first, ...rest] = GOOGLE_FIELD_RULES.flatMap(([pattern, kind]) =>
    fields.some((field) => pattern.test(field)) ? [kind] : [],
  )
  if (first) {
    return [first, ...rest]
  }
  return [resourceType.includes("CRITERION") ? "targeting" : "other"]
}

const RESOURCE_ID = {
  campaign: /\/campaigns\/(\d+)$/,
  adGroup: /\/adGroups\/(\d+)$/,
  adGroupAd: /\/adGroupAds\/(\d+~\d+)$/,
  ad: /\/ads\/(\d+)$/,
} as const

/** The object a Google event is about, from its resource names (an ad id is `adGroupId~adId`). */
export function googleObjectOf(
  row: Pick<
    GoogleAdsChangeEventRow,
    "changeResourceName" | "campaign" | "adGroup"
  >,
): { level: AdsLevel | null; objectId: string | null } {
  // A budget is not a campaign: its change belongs to the campaign Google attributes it to.
  const own = row.changeResourceName ?? ""
  const ad = RESOURCE_ID.adGroupAd.exec(own)?.[1]
  if (ad) {
    return { level: "ad", objectId: ad }
  }
  // An `AD` change names the ad alone: with the ad group Google attributes it to, it is the writable `adGroupId~adId`.
  const adId = RESOURCE_ID.ad.exec(own)?.[1]
  if (adId) {
    const parent = RESOURCE_ID.adGroup.exec(row.adGroup ?? "")?.[1]
    return parent
      ? { level: "ad", objectId: `${parent}~${adId}` }
      : { level: null, objectId: null }
  }
  const adGroup =
    RESOURCE_ID.adGroup.exec(own)?.[1] ??
    RESOURCE_ID.adGroup.exec(row.adGroup ?? "")?.[1]
  if (adGroup) {
    return { level: "adSet", objectId: adGroup }
  }
  const campaign =
    RESOURCE_ID.campaign.exec(own)?.[1] ??
    RESOURCE_ID.campaign.exec(row.campaign ?? "")?.[1]
  return campaign
    ? { level: "campaign", objectId: campaign }
    : { level: null, objectId: null }
}

const LOCAL_TIME =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/

/**
 * Google's `change_date_time` is the account's wall clock. The instant it
 * names is the one whose offset in the account's zone brings the wall clock
 * back; across a repeated or skipped hour the offset after the guess decides.
 * Null for a text we cannot read or a zone we do not know.
 */
export function googleInstantOf(
  localText: string,
  timeZone: string,
): Date | null {
  const match = LOCAL_TIME.exec(localText)
  if (!match) {
    return null
  }
  const [, year, month, day, hour, minute, second, fraction] = match
  const wallClockMs = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    Math.floor(Number(`0.${fraction ?? "0"}`) * 1000),
  )
  try {
    const firstOffset = getZoneOffsetMs(new Date(wallClockMs), timeZone)
    const guess = wallClockMs - firstOffset
    const settledOffset = getZoneOffsetMs(new Date(guess), timeZone)
    return new Date(wallClockMs - settledOffset)
  } catch (err) {
    if (err instanceof RangeError) {
      return null
    }
    throw err
  }
}

/** The account's wall clock at `instant`, `yyyy-MM-dd HH:mm:ss`; null for an unknown zone. */
function localTextOf(instant: Date, timeZone: string): string | null {
  try {
    const wallClockMs =
      Math.floor(instant.getTime() / 1000) * 1000 +
      getZoneOffsetMs(instant, timeZone)
    return new Date(wallClockMs).toISOString().slice(0, 19).replace("T", " ")
  } catch (err) {
    if (err instanceof RangeError) {
      return null
    }
    throw err
  }
}

const THREE_HOURS_MS = 3 * 60 * 60 * 1000
const SECOND_MS = 1000

/**
 * The window in the account's wall clock, each end converted at its own
 * instant: exact, never wider than asked (a history page's cursor must only
 * ever move back, so rows beyond the window must not be read and counted).
 * The start is cut down and the end rounded UP to a whole second, so a window
 * inside one second still asks for it. Only when a clock change makes the two
 * local times cross (an end inside a repeated hour) is it widened by the shift
 * on both sides: the caller filters by the real instant.
 */
export function googleLocalWindowOf(
  window: { from: Date; to: Date },
  timeZone: string,
): { from: string; to: string } | null {
  const roundedTo = new Date(
    Math.ceil(window.to.getTime() / SECOND_MS) * SECOND_MS,
  )
  const from = localTextOf(window.from, timeZone)
  const to = localTextOf(roundedTo, timeZone)
  if (!(from && to)) {
    return null
  }
  if (from < to) {
    return { from, to }
  }
  const wide = (text: string, shiftMs: number): string =>
    new Date(Date.parse(`${text.replace(" ", "T")}Z`) + shiftMs)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ")
  return { from: wide(to, -THREE_HOURS_MS), to: wide(from, THREE_HOURS_MS) }
}

export function googleEventOf(
  customerId: string,
  timeZone: string,
  row: GoogleAdsChangeEventRow,
): NetworkEventDraft | null {
  const occurred = googleInstantOf(row.changeDateTime, timeZone)
  if (!occurred) {
    return null
  }
  const { level, objectId } = googleObjectOf(row)
  const toolKind = TOOL_OF_CLIENT_TYPE[row.clientType ?? ""] ?? "other"
  return {
    // A person in Google's own screen is never us; the API is us or any other client of the account.
    mayBeOurs: toolKind === "api",
    event: {
      eventKey: row.resourceName.split("/changeEvents/")[1] ?? row.resourceName,
      occurredAt: occurred.toISOString(),
      network: "google",
      adAccountId: customerId,
      level,
      objectId,
      objectName: null,
      kinds: googleKindsOf(
        row.resourceChangeOperation,
        row.changeResourceType,
        row.changedFields,
      ),
      vendorType: [row.changeResourceType, row.resourceChangeOperation]
        .filter(Boolean)
        .join(" "),
      tool: { kind: toolKind, name: null },
      actor: row.userEmail ? { name: row.userEmail } : null,
      origin: "unknown",
      possibleRelatedChangeIds: [],
    },
  }
}
