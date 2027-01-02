import {
  CREATIVE_THUMBNAIL_SIZE,
  GRAPH_REQUEST_TIMEOUT_MS,
  type GraphAttemptControl,
  listAdsByIds,
} from "@chatbotx.io/integration-facebook-ads"
import { distributedStore } from "@chatbotx.io/redis"
import {
  BUILD_RATE_LIMITED,
  failureOf,
  isBuildAllowed,
} from "../ads-analytics/ad-performance-report-reads"
import {
  createReportRequestScope,
  type ReportingSources,
  readAccountThroughCandidates,
} from "../ads-analytics/reporting-sources"
import { findAdsThrottleGate } from "../ads-analytics/throttle-gate"
import { logger } from "../logger"
import {
  type CreativeContent,
  extractCreativeContent,
  NO_CREATIVE_CONTENT,
} from "./extract"
import type { AdsCreative, ReadyAdsCreatives } from "./schema"

/** Meta documents no expiry for a creative's image URLs; 30 minutes is our own policy. */
const DETAILS_TTL_SECONDS = 30 * 60
/** Bump when the fields read, or what is kept of them, change: an entry under the old version is never read. */
const DETAILS_FIELDS_VERSION = 1
const LOCK_TTL_SECONDS = 60
/** A second request for the same account waits this long (polling) for the first one's read before giving up. */
const LOCK_WAIT_MS = 3000
const LOCK_POLL_MS = 250
const BUSY_RETRY_AFTER_SECONDS = 5

export type DetailsWarning = NonNullable<ReadyAdsCreatives["detailsWarning"]>

export type CreativeDetails = {
  status: AdsCreative["detailsStatus"]
  content: CreativeContent
}

/** One creative of the page and the ad that stands for it (the ad whose creative Meta is asked for). */
type DetailsRequest = { creativeId: string; adId: string }

type DetailsRead = {
  byCreativeId: Map<string, CreativeDetails>
  warning: DetailsWarning | null
}

class DetailsRefusedError extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const lockKeyOf = (workspaceId: string, adAccountId: string) =>
  `ads:creatives:details-lock:${workspaceId}:${adAccountId}`

/**
 * One creative's entry: the workspace, the account and the sources (a
 * reconnect changes who may read it), the fields version, the thumbnail size
 * and the creative. Two workspaces, accounts or creatives never share one.
 */
export const creativeDetailsKeyOf = (input: {
  workspaceId: string
  adAccountId: string
  sourcesFingerprint: string
  creativeId: string
}): string =>
  `ads:creatives:details:v${DETAILS_FIELDS_VERSION}:t${CREATIVE_THUMBNAIL_SIZE}:${input.workspaceId}:${input.adAccountId}:${input.sourcesFingerprint}:${input.creativeId}`

/** The cache is protection, not a dependency: a store failure reads as a miss. */
async function readCached(
  keys: string[],
): Promise<Record<string, CreativeContent | null>> {
  try {
    return await distributedStore.getAll<CreativeContent>(keys)
  } catch (err) {
    logger.warn({ err }, "Creative details cache could not be read")
    return {}
  }
}

async function writeCached(
  entries: { key: string; value: CreativeContent }[],
): Promise<void> {
  try {
    await distributedStore.putMany(
      entries.map((entry) => ({ ...entry, ttlInSeconds: DETAILS_TTL_SECONDS })),
    )
  } catch (err) {
    logger.warn({ err }, "Creative details cache could not be written")
  }
}

/**
 * Asked before every physical Meta request of the details chain (the first,
 * each id chunk, each page): the account and app throttle gates, and the
 * workspace's report-build budget once for the whole chain. A refusal is
 * recorded (`refusal()`), then thrown to stop the read; the client's own
 * retries are off. Last of all, a request that could outlive the account
 * lock's lease (one Graph timeout past now) is refused as `busy`.
 */
function attemptControlOf(input: {
  workspaceId: string
  adAccountId: string
  /** Epoch ms the account lock's lease ends: no request may start that could outlive it. */
  leaseEndsAt: number
}): {
  control: GraphAttemptControl
  refusal: () => DetailsWarning | null
} {
  let refusal: DetailsWarning | null = null
  let isBudgetTaken = false
  const refuse = (warning: DetailsWarning): never => {
    refusal = warning
    throw new DetailsRefusedError("Creative details attempt refused")
  }
  return {
    refusal: () => refusal,
    control: {
      retryTransient: false,
      onAttempt: async () => {
        const gate = await findAdsThrottleGate({
          target: {
            kind: "account",
            adAccountId: input.adAccountId,
            businessUseCase: "ads_management",
          },
        })
        if (gate) {
          refuse({
            reason: gate === "app" ? "appThrottled" : "accountThrottled",
          })
        }
        if (!isBudgetTaken) {
          if (!(await isBuildAllowed(input.workspaceId))) {
            refuse({
              reason: BUILD_RATE_LIMITED.reason,
              retryAfterSeconds: BUILD_RATE_LIMITED.retryAfterSeconds,
            })
          }
          isBudgetTaken = true
        }
        // Last, right before the request is sent (the gate and budget reads above take time): one that could still be running when the lease ends is not started, and the rest of the page is `busy`.
        if (Date.now() + GRAPH_REQUEST_TIMEOUT_MS > input.leaseEndsAt) {
          refuse({
            reason: "busy",
            retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS,
          })
        }
      },
    },
  }
}

const NOT_LOADED: CreativeDetails = {
  status: "notLoaded",
  content: NO_CREATIVE_CONTENT,
}

/** A creative Meta does not return (or whose ads are all deleted, so it is never asked about). */
export const NOT_FOUND: CreativeDetails = {
  status: "notFound",
  content: NO_CREATIVE_CONTENT,
}

/** The warning a failed candidate read is shown as. */
function warningOfFailure(
  failure: ReturnType<typeof failureOf>,
): DetailsWarning {
  switch (failure.state) {
    case "unavailable":
      return {
        reason: failure.reason,
        ...(failure.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: failure.retryAfterSeconds }),
      }
    case "reconnectRequired":
    case "adAccountNotFound":
      return { reason: failure.state }
    default:
      return { reason: "providerUnavailable" }
  }
}

/**
 * Reads Meta for the creatives that are not cached: one lookup of the
 * representative ads (`id IN`, chunked, with the nested creative), never one
 * call per creative. Only this account's ads are asked for.
 */
async function readMisses(input: {
  workspaceId: string
  adAccountId: string
  sources: ReportingSources
  misses: DetailsRequest[]
  leaseEndsAt: number
}): Promise<{
  read: Map<string, CreativeDetails>
  warning: DetailsWarning | null
}> {
  const { workspaceId, adAccountId, sources, misses, leaseEndsAt } = input
  const { control, refusal } = attemptControlOf({
    workspaceId,
    adAccountId,
    leaseEndsAt,
  })
  const outcome = await readAccountThroughCandidates({
    adAccountId,
    candidates: sources.candidatesFor(adAccountId),
    businessUseCase: "ads_management",
    scope: createReportRequestScope(),
    // The throttle gates are asked by `attempts` before every request: no second `shouldStop` read of them.
    read: (ctx) =>
      listAdsByIds({
        accessToken: ctx.auth.accessToken,
        adAccountId,
        adIds: misses.map((miss) => miss.adId),
        creative: "details",
        attempts: control,
      }),
  })
  const refused = refusal()
  if (refused) {
    return { read: new Map(), warning: refused }
  }
  if (outcome.status !== "ok") {
    return { read: new Map(), warning: warningOfFailure(failureOf(outcome)) }
  }
  const adsById = new Map(outcome.value.map((ad) => [ad.id, ad]))
  const read = new Map<string, CreativeDetails>()
  for (const miss of misses) {
    const creative = adsById.get(miss.adId)?.creative
    if (!creative) {
      read.set(miss.creativeId, NOT_FOUND)
    } else if (creative.id === miss.creativeId) {
      read.set(miss.creativeId, {
        status: "ready",
        content: extractCreativeContent(creative),
      })
    } else {
      // The ad changed creative since the report's snapshot: never attach another creative's media.
      read.set(miss.creativeId, {
        status: "creativeChanged",
        content: NO_CREATIVE_CONTENT,
      })
    }
  }
  return { read, warning: null }
}

/**
 * The content of the page's creatives. Cached ones come from one bulk read;
 * the rest are read from Meta under the account's lock (one details chain per
 * account at a time across requests; a second request waits briefly, then
 * serves what is cached and placeholders) and admitted like every report read
 * (throttle gates before every request, the workspace build budget once).
 * Nothing here fails the page: a refusal or failure is `warning`, and the
 * cards carry `notLoaded` content.
 */
export async function readCreativeDetails(input: {
  workspaceId: string
  adAccountId: string
  sources: ReportingSources
  requests: DetailsRequest[]
}): Promise<DetailsRead> {
  const { workspaceId, adAccountId, sources, requests } = input
  // Nothing to read (a page of creatives with only deleted ads): no cache read, no lock.
  if (requests.length === 0) {
    return { byCreativeId: new Map(), warning: null }
  }
  const keyOf = (creativeId: string) =>
    creativeDetailsKeyOf({
      workspaceId,
      adAccountId,
      sourcesFingerprint: sources.sourcesFingerprint,
      creativeId,
    })
  const byCreativeId = new Map<string, CreativeDetails>()
  const takeCached = async (pending: DetailsRequest[]) => {
    const cached = await readCached(
      pending.map((request) => keyOf(request.creativeId)),
    )
    for (const request of pending) {
      const content = cached[keyOf(request.creativeId)]
      if (content) {
        byCreativeId.set(request.creativeId, { status: "ready", content })
      }
    }
    return pending.filter((request) => !byCreativeId.has(request.creativeId))
  }
  const notLoaded = (pending: DetailsRequest[]) => {
    for (const request of pending) {
      byCreativeId.set(request.creativeId, NOT_LOADED)
    }
  }

  let misses = await takeCached(requests)
  if (misses.length === 0) {
    return { byCreativeId, warning: null }
  }
  const lockKey = lockKeyOf(workspaceId, adAccountId)
  const owner = crypto.randomUUID()
  // The lease runs from the moment of the claim call that won (taken before it, so never later than the store's own clock).
  let claimedAt = Date.now()
  const claim = () => {
    claimedAt = Date.now()
    return distributedStore.claimKey(lockKey, owner, LOCK_TTL_SECONDS)
  }
  let isLocked: boolean
  try {
    isLocked = await claim()
    for (
      let waited = 0;
      !isLocked && waited < LOCK_WAIT_MS;
      waited += LOCK_POLL_MS
    ) {
      await sleep(LOCK_POLL_MS)
      misses = await takeCached(misses)
      if (misses.length === 0) {
        return { byCreativeId, warning: null }
      }
      isLocked = await claim()
    }
  } catch (err) {
    // Without the lock store the one-chain-per-account guarantee is gone: read nothing.
    logger.warn({ err, workspaceId }, "Creative details lock unavailable")
    notLoaded(misses)
    return { byCreativeId, warning: { reason: "providerUnavailable" } }
  }
  if (!isLocked) {
    notLoaded(misses)
    return {
      byCreativeId,
      warning: { reason: "busy", retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS },
    }
  }
  try {
    // The holder before us may have filled the cache while we waited.
    misses = await takeCached(misses)
    if (misses.length === 0) {
      return { byCreativeId, warning: null }
    }
    // The lock bounds the Meta load (best effort: a response body can still be read past it). It is not what keeps the
    // cache correct: every entry is the content Meta returned for that creative, so an overlapping chain can only write
    // the same content again, and no atomic owner-checked write is needed.
    const leaseEndsAt = claimedAt + LOCK_TTL_SECONDS * 1000
    const { read, warning } = await readMisses({
      workspaceId,
      adAccountId,
      sources,
      misses,
      leaseEndsAt,
    })
    for (const [creativeId, details] of read) {
      byCreativeId.set(creativeId, details)
    }
    notLoaded(misses.filter((miss) => !read.has(miss.creativeId)))
    // Past the lease another chain may hold the account: this one writes nothing.
    if (Date.now() < leaseEndsAt) {
      await writeCached(
        [...read]
          .filter(([, details]) => details.status === "ready")
          .map(([creativeId, details]) => ({
            key: keyOf(creativeId),
            value: details.content,
          })),
      )
    }
    return { byCreativeId, warning }
  } finally {
    try {
      await distributedStore.releaseKeyIfOwner(lockKey, owner)
    } catch (err) {
      // The lock's own TTL frees it; a release that fails must not fail a page that was read.
      logger.warn({ err, workspaceId }, "Creative details lock not released")
    }
  }
}
