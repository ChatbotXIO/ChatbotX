import type { GoogleAdsAccessLevel } from "@chatbotx.io/database/partials"
import { distributedStore } from "@chatbotx.io/redis"
import {
  chargeGoogleAcceleratorQuota,
  chargeGoogleReadQuota,
} from "../ads-analytics/google-read-quota"
import { findAdsThrottleGate } from "../ads-analytics/throttle-gate"
import { chargeTiktokRequest } from "../ads-analytics/tiktok-read-quota"
import { logger } from "../logger"
import {
  type BulkJobClass,
  CEILING_SHARE_BY_CLASS,
  PER_WINDOW_BUDGETS,
  SIGNAL_BUDGET,
  WORKSPACE_BUDGET_SHARE,
} from "./cost-model"
import { isAdsSyncEnabled } from "./keys"

/**
 * Admission of every request of a BULK sync class (plan §4.4). One call per
 * request: each page, retry and capability probe is charged here before it is
 * sent. A refusal means "later" (`retryAfterSeconds`), never a failure.
 *
 * Layers, lowest first (unchanged, still the only thing interactive reads see):
 * Google `chargeGoogleReadQuota` (rolling 24 h per credential and workspace),
 * Meta `findAdsThrottleGate` (reacts to throttle answers), TikTok
 * `chargeTiktokRequest` (per second and minute, per app and endpoint). Above
 * them, bulk classes pass a class ceiling (`CEILING_SHARE_BY_CLASS`) and, for
 * Meta and TikTok, our own windowed counters per credential and workspace.
 *
 * Redis outage: the bulk path FAILS CLOSED for every network (the lower TikTok
 * and Meta gates fail open, which is fine for one interactive read and wrong
 * for a fleet): the request is refused as `storeUnavailable` and bulk sync
 * pauses; interactive reads keep today's behaviour and never come here.
 */
export type AdmissionTarget =
  | {
      network: "google"
      credentialId: string
      accessLevel: GoogleAdsAccessLevel
    }
  | {
      network: "meta"
      credentialId: string
      /** Null for the account-list read (no account yet): only the budget applies. */
      adAccountId: string | null
    }
  | {
      network: "tiktok"
      credentialId: string
      appId: string
      advertiserId: string
      endpoint: string
    }

export type AdmissionRequest = {
  workspaceId: string
  jobClass: BulkJobClass
  target: AdmissionTarget
  /** Operations the request costs (default 1). */
  operations?: number
  now?: number
}

export type AdmissionRefusal =
  | "killSwitch"
  | "budget"
  | "providerThrottled"
  | "storeUnavailable"

export type AdmissionResult =
  | { admitted: true }
  | { admitted: false; reason: AdmissionRefusal; retryAfterSeconds: number }

/** Meta counts these reads against its insights bucket; inventory edges are ads_management. */
const INSIGHTS_JOB_CLASSES: ReadonlySet<BulkJobClass> = new Set([
  "insights",
  "correction",
  "backfill",
])

const STORE_UNAVAILABLE_RETRY_SECONDS = 60
const KILL_SWITCH_RETRY_SECONDS = 15 * 60

const refuseAdmission = (
  reason: AdmissionRefusal,
  retryAfterSeconds: number,
): AdmissionResult => ({ admitted: false, reason, retryAfterSeconds })

/** Counts `operations` in a fixed window and takes them back when over `limit`. */
async function chargeFixedWindow(input: {
  key: string
  windowSeconds: number
  limit: number
  operations: number
}): Promise<boolean> {
  const usedOperations = await distributedStore.incrWithWindow(
    input.key,
    input.windowSeconds * 2,
    input.operations,
  )
  if (usedOperations <= input.limit) {
    return true
  }
  await distributedStore.incrementCounter(input.key, -input.operations)
  return false
}

async function admitPerWindowBudget(
  request: AdmissionRequest & {
    target: { network: keyof typeof PER_WINDOW_BUDGETS; credentialId: string }
  },
): Promise<AdmissionResult> {
  const { network } = request.target
  const budget = PER_WINDOW_BUDGETS[network]
  const operations = request.operations ?? 1
  const now = request.now ?? Date.now()
  const windowIndex = Math.floor(now / 1000 / budget.windowSeconds)
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((windowIndex + 1) * budget.windowSeconds - now / 1000),
  )
  const credentialLimit = Math.floor(
    budget.credentialOperations * CEILING_SHARE_BY_CLASS[request.jobClass],
  )
  const workspaceKey = `ads:sync:budget:${network}:${request.target.credentialId}:ws:${request.workspaceId}:${windowIndex}`
  const isWorkspaceWithinBudget = await chargeFixedWindow({
    key: workspaceKey,
    windowSeconds: budget.windowSeconds,
    limit: Math.floor(credentialLimit * WORKSPACE_BUDGET_SHARE),
    operations,
  })
  if (!isWorkspaceWithinBudget) {
    return refuseAdmission("budget", retryAfterSeconds)
  }
  const credentialKey = `ads:sync:budget:${network}:${request.target.credentialId}:${windowIndex}`
  const isCredentialWithinBudget = await chargeFixedWindow({
    key: credentialKey,
    windowSeconds: budget.windowSeconds,
    limit: credentialLimit,
    operations,
  })
  if (!isCredentialWithinBudget) {
    await distributedStore.incrementCounter(workspaceKey, -operations)
    return refuseAdmission("budget", retryAfterSeconds)
  }
  return { admitted: true }
}

type NetworkTarget<N extends AdmissionTarget["network"]> = Extract<
  AdmissionTarget,
  { network: N }
>
type AdmitForNetwork<N extends AdmissionTarget["network"]> = (
  request: AdmissionRequest & { target: NetworkTarget<N> },
) => Promise<AdmissionResult>

/**
 * Google: its own rolling daily counter is the whole budget, at the class
 * ceiling. The accelerator class is also held to its own slice of the cap, so
 * polls never use the room scheduled inventory is planned against.
 */
const admitGoogle: AdmitForNetwork<"google"> = async (request) => {
  const baseCharge = {
    credentialId: request.target.credentialId,
    workspaceId: request.workspaceId,
    accessLevel: request.target.accessLevel,
    ...(request.operations === undefined
      ? {}
      : { operations: request.operations }),
    ...(request.now === undefined ? {} : { now: request.now }),
  }
  const acceleratorSlice =
    request.jobClass === "accelerated"
      ? await chargeGoogleAcceleratorQuota(baseCharge)
      : null
  if (acceleratorSlice && !acceleratorSlice.allowed) {
    return refuseAdmission("budget", acceleratorSlice.retryAfterSeconds)
  }
  const quota = await chargeGoogleReadQuota({
    ...baseCharge,
    ceilingShare: CEILING_SHARE_BY_CLASS[request.jobClass],
  })
  if (quota.allowed) {
    return { admitted: true }
  }
  await acceleratorSlice?.takeBack()
  return refuseAdmission("budget", quota.retryAfterSeconds)
}

/**
 * Meta limits requests per ad account too, so one account has its own hourly
 * ceiling next to the shared pool: a single large account cannot spend the
 * pool, and its own limit is respected (docs only, not checked on a real
 * account: Meta's rate-limit page names 300 an hour per ad account for the
 * Development tier).
 */
const META_ACCOUNT_HOURLY_OPERATIONS = 300

/** Meta: the per-account ceiling, our windowed budget, then the throttle gate its answers open. */
const admitMeta: AdmitForNetwork<"meta"> = async (request) => {
  const { target } = request
  const operations = request.operations ?? 1
  const now = request.now ?? Date.now()
  if (target.adAccountId !== null) {
    const hourIndex = Math.floor(now / 1000 / 3600)
    const accountHourKey = `ads:sync:budget:meta:account:${target.adAccountId}:${hourIndex}`
    const isAccountWithinBudget = await chargeFixedWindow({
      key: accountHourKey,
      windowSeconds: 3600,
      limit: Math.floor(
        META_ACCOUNT_HOURLY_OPERATIONS *
          CEILING_SHARE_BY_CLASS[request.jobClass],
      ),
      operations,
    })
    if (!isAccountWithinBudget) {
      return refuseAdmission(
        "budget",
        Math.max(1, Math.ceil((hourIndex + 1) * 3600 - now / 1000)),
      )
    }
  }
  const windowAdmission = await admitPerWindowBudget(request)
  if (!windowAdmission.admitted && target.adAccountId !== null) {
    await distributedStore.incrementCounter(
      `ads:sync:budget:meta:account:${target.adAccountId}:${Math.floor(now / 1000 / 3600)}`,
      -operations,
    )
  }
  if (!windowAdmission.admitted || target.adAccountId === null) {
    return windowAdmission
  }
  const throttleGate = await findAdsThrottleGate({
    target: {
      kind: "account",
      adAccountId: target.adAccountId,
      businessUseCase: INSIGHTS_JOB_CLASSES.has(request.jobClass)
        ? "ads_insights"
        : "ads_management",
    },
  })
  return throttleGate
    ? refuseAdmission("providerThrottled", 5 * 60)
    : { admitted: true }
}

/** TikTok: our windowed budget, then the per-second and per-minute gate of the app and endpoint. */
const admitTiktok: AdmitForNetwork<"tiktok"> = async (request) => {
  const windowAdmission = await admitPerWindowBudget(request)
  if (!windowAdmission.admitted) {
    return windowAdmission
  }
  const tiktokCharge = await chargeTiktokRequest({
    appId: request.target.appId,
    advertiserId: request.target.advertiserId,
    endpoint: request.target.endpoint,
  })
  return tiktokCharge.allowed
    ? { admitted: true }
    : refuseAdmission("providerThrottled", tiktokCharge.retryAfterSeconds)
}

const ADMIT_BY_NETWORK: {
  [N in AdmissionTarget["network"]]: AdmitForNetwork<N>
} = { google: admitGoogle, meta: admitMeta, tiktok: admitTiktok }

/** Probes the budget store: the lower gates swallow a Redis error, bulk must not. */
async function isBudgetStoreReachable(): Promise<boolean> {
  try {
    await distributedStore.getAll<number>(["ads:sync:budget:probe"])
    return true
  } catch (err) {
    logger.warn({ err }, "Ads sync budget store unavailable")
    return false
  }
}

export async function admitBulkRead(
  request: AdmissionRequest,
): Promise<AdmissionResult> {
  if (!isAdsSyncEnabled()) {
    return refuseAdmission("killSwitch", KILL_SWITCH_RETRY_SECONDS)
  }
  if (!(await isBudgetStoreReachable())) {
    return refuseAdmission("storeUnavailable", STORE_UNAVAILABLE_RETRY_SECONDS)
  }
  try {
    const admitForNetwork = ADMIT_BY_NETWORK[request.target.network] as (
      request: AdmissionRequest,
    ) => Promise<AdmissionResult>
    return await admitForNetwork(request)
  } catch (err) {
    logger.warn({ err }, "Ads sync admission failed")
    return refuseAdmission("storeUnavailable", STORE_UNAVAILABLE_RETRY_SECONDS)
  }
}

/**
 * Admission of one lead status signal handed to a network (class `signal`): a counter per
 * credential and per workspace in the window, apart from the read budgets. A refusal means
 * "later", never a failure. Fails CLOSED when the budget store is down, like every bulk class.
 */
export async function admitSignal(request: {
  workspaceId: string
  network: string
  /** The account the network knows us by (Google: the customer id). */
  credentialKey: string
  now?: number
}): Promise<AdmissionResult> {
  if (!(await isBudgetStoreReachable())) {
    return refuseAdmission("storeUnavailable", STORE_UNAVAILABLE_RETRY_SECONDS)
  }
  const { windowSeconds, credentialOperations } = SIGNAL_BUDGET
  const now = request.now ?? Date.now()
  const windowIndex = Math.floor(now / 1000 / windowSeconds)
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((windowIndex + 1) * windowSeconds - now / 1000),
  )
  const keyBase = `ads:signal:budget:${request.network}:${request.credentialKey}`
  try {
    const workspaceKey = `${keyBase}:ws:${request.workspaceId}:${windowIndex}`
    const isWorkspaceWithinBudget = await chargeFixedWindow({
      key: workspaceKey,
      windowSeconds,
      limit: Math.floor(credentialOperations * WORKSPACE_BUDGET_SHARE),
      operations: 1,
    })
    if (!isWorkspaceWithinBudget) {
      return refuseAdmission("budget", retryAfterSeconds)
    }
    const credentialKey = `${keyBase}:${windowIndex}`
    const isCredentialWithinBudget = await chargeFixedWindow({
      key: credentialKey,
      windowSeconds,
      limit: credentialOperations,
      operations: 1,
    })
    if (!isCredentialWithinBudget) {
      await distributedStore.incrementCounter(workspaceKey, -1)
      return refuseAdmission("budget", retryAfterSeconds)
    }
    return { admitted: true }
  } catch (err) {
    logger.warn({ err }, "Ads lead signal admission failed")
    return refuseAdmission("storeUnavailable", STORE_UNAVAILABLE_RETRY_SECONDS)
  }
}
