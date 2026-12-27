import { getAccountActivities } from "@chatbotx.io/integration-facebook-ads"
import {
  createReadScope,
  readThroughCandidates,
} from "../ads-analytics/ad-performance-report-reads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import {
  createReportRequestScope,
  resolveReportingSources,
} from "../ads-analytics/reporting-sources"
import { codeOfReadFailure } from "../ads-entity-management/meta-resolve"
import {
  chargeMetaPoints,
  META_READ_POINTS,
} from "../ads-entity-management/write-admission"
import { ChatbotXException } from "../errors"
import { metaEventOf } from "./events"
import {
  isOnlyInSecondOf,
  NETWORK_READ_CAP,
  type NetworkRead,
  unavailable,
} from "./network-read"

const BARE_ACCOUNT_NUMBER = /^\d+$/

/** Meta's ids are `act_` plus digits; a bare number is the same account. */
export const metaAccountIdOf = (raw: string): string =>
  BARE_ACCOUNT_NUMBER.test(raw) ? `act_${raw}` : raw

/** Times in the order Meta sent them are newest first (the only order a cut list can be continued from). */
const isNewestFirst = (times: readonly number[]): boolean =>
  times.every((time, index) => index === 0 || time <= (times[index - 1] ?? 0))

/**
 * The account's activities in `[from, to)`: resolved to one of the workspace's
 * own accounts first (an account the workspace does not have is
 * `adAccountNotFound`, but never while the account list itself is unreadable
 * or needs a reconnect: then the answer is `unavailable`), read through the
 * account's connections (token failover, throttle gate), every physical
 * attempt counted as a read point and refused when the account's window is
 * full. Meta orders and retains by rules it does not document: a cut list is
 * continued only when it is verifiably newest first.
 */
export async function readMetaNetworkEvents(input: {
  workspaceId: string
  adAccountId: string
  from: Date
  to: Date
  level: AdsLevel | undefined
  objectId: string | undefined
}): Promise<NetworkRead> {
  const { workspaceId } = input
  const requested = metaAccountIdOf(input.adAccountId)
  const sources = await resolveReportingSources(workspaceId)
  const account = sources.accounts.find((listed) => listed.id === requested)
  if (!account) {
    if (sources.sources.length === 0) {
      return unavailable("notConnected")
    }
    // A list that could not be read says nothing about the account: an outage is never reported as a reconnect.
    if (!sources.accountsComplete || sources.unreadSources.length > 0) {
      return unavailable("providerUnavailable")
    }
    if (sources.unusableSources.length > 0) {
      return unavailable("reconnectRequired")
    }
    throw new ChatbotXException(
      "The ad account is not one of the workspace's accounts",
      "adAccountNotFound",
      404,
    )
  }
  const scope = createReadScope(
    { workspaceId, adAccountId: account.id },
    sources,
    createReportRequestScope(),
  )
  const refusal: { retryAfterSeconds: number | null } = {
    retryAfterSeconds: null,
  }
  const readOutcome = readThroughCandidates(scope, {
    businessUseCase: "ads_management",
    read: (accessToken, shouldStop) =>
      getAccountActivities({
        accessToken,
        adAccountId: account.id,
        since: input.from,
        until: input.to,
        maxRows: NETWORK_READ_CAP,
        shouldStop,
        ...(input.objectId === undefined ? {} : { objectId: input.objectId }),
        attempts: {
          onAttempt: async () => {
            const charge = await chargeMetaPoints({
              adAccountId: account.id,
              points: META_READ_POINTS,
              enforce: true,
            })
            if (!charge.allowed) {
              refusal.retryAfterSeconds = charge.retryAfterSeconds
              throw new Error("Ads network history read refused")
            }
          },
        },
      }),
  })
  let read: Awaited<typeof readOutcome>
  try {
    read = await readOutcome
  } catch (err) {
    // The refusal of an attempt is thrown from inside the read: it is ours, not a failure of the network.
    if (refusal.retryAfterSeconds !== null) {
      return unavailable("throttled", refusal.retryAfterSeconds)
    }
    throw err
  }
  if (refusal.retryAfterSeconds !== null) {
    return unavailable("throttled", refusal.retryAfterSeconds)
  }
  if (read.status !== "ok") {
    const { code, retryAfterSeconds } = codeOfReadFailure(read)
    return unavailable(code, retryAfterSeconds)
  }
  const { data: activities, truncated } = read.value
  const drafts = await Promise.all(
    activities.map((activity) => metaEventOf(account.id, activity)),
  )
  const inWindow = drafts.flatMap((draft) => {
    const event = draft?.event
    const at = event ? Date.parse(event.occurredAt) : Number.NaN
    return event && at >= input.from.getTime() && at < input.to.getTime()
      ? [event]
      : []
  })
  const events = inWindow.filter(
    (event) =>
      (input.level === undefined || event.level === input.level) &&
      (input.objectId === undefined || event.objectId === input.objectId),
  )
  if (!truncated) {
    return { status: "ok", events, floorMs: null }
  }
  // Only a read verifiably newest first can be continued from its oldest time.
  const times = activities.flatMap((activity) => {
    const time = Date.parse(activity.eventTime)
    return Number.isNaN(time) ? [] : [time]
  })
  const windowTimes = inWindow.map((event) => Date.parse(event.occurredAt))
  if (!isNewestFirst(times) || windowTimes.length === 0) {
    return { status: "ok", events, floorMs: null, cannotContinue: true }
  }
  const floorMs = Math.min(...windowTimes)
  return {
    status: "ok",
    events,
    floorMs,
    isFloorSaturated: isOnlyInSecondOf(floorMs, windowTimes),
  }
}
