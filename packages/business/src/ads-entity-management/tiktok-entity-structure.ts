import {
  checkTiktokCampaignCopyTask,
  createTiktokCampaignCopyTask,
  readTiktokBudgetObject,
} from "@chatbotx.io/integration-tiktok-ads"
import { bumpMutationGeneration } from "../ads-analytics/mutation-generation"
import type {
  AdsAcceptedReconciler,
  AdsEntityDuplicateRow,
  AdsEntityDuplicator,
} from "../ads-analytics/network-adapter"
import { chargeTiktokRequest } from "../ads-analytics/tiktok-read-quota"
import {
  chargedTiktokRead,
  tiktokReportingAccessOf,
} from "../ads-analytics/tiktok-reporting-access"
import { logger } from "../logger"
import { bumpAfter } from "./change-slots"
import type { DuplicateEntityCode } from "./entity-structure-schema"
import { codeOfReportFailure } from "./refusal"
import { reserveObjectChange } from "./reservation"
import { resolveBudgetTarget } from "./tiktok-entity-change"
import { outcomeOfSendError } from "./tiktok-status"

// `ads.duplicateEntity` for TikTok: one campaign through the asynchronous copy
// task (`/campaign/copy/task/create/`, polled with `/campaign/copy/task/check/`).
// Docs only, not checked on a real account; the fields still to check are
// listed in `integrations/tiktok-ads/src/apis/entity-write.ts`.

/**
 * From this day TikTok no longer copies Sales, App Promotion and Lead
 * Generation campaigns, except a Search Legacy Manual Flow one (we cannot tell
 * which it is), so those are `copyNotAvailable` here. Before it, every ordinary
 * campaign is copyable. The objective names are TikTok's `objective_type`
 * values (TO CHECK against the enumeration).
 */
export const TIKTOK_COPY_CUTOFF = new Date("2027-01-01T00:00:00Z")
export const TIKTOK_COPY_REFUSED_OBJECTIVES: ReadonlySet<string> = new Set([
  "PRODUCT_SALES",
  "WEB_CONVERSIONS",
  "APP_PROMOTION",
  "LEAD_GENERATION",
])

/** The objectives TikTok copies at all (PRODUCT_SALES never). */
export const TIKTOK_COPYABLE_OBJECTIVES: ReadonlySet<string> = new Set([
  "REACH",
  "TRAFFIC",
  "VIDEO_VIEWS",
  "ENGAGEMENT",
  "APP_PROMOTION",
  "LEAD_GENERATION",
  "WEB_CONVERSIONS",
])

/** Whether TikTok copies a campaign of this objective now; an objective we were not told is never assumed. */
export const isTiktokCampaignCopyable = (
  objectiveType: string | null,
  now: Date,
): boolean => {
  if (
    objectiveType === null ||
    !TIKTOK_COPYABLE_OBJECTIVES.has(objectiveType)
  ) {
    return false
  }
  // After the cutoff only a Search campaign of these objectives is still copied; we do not read `is_search_campaign`, so none is (fail safe).
  return (
    now < TIKTOK_COPY_CUTOFF ||
    !TIKTOK_COPY_REFUSED_OBJECTIVES.has(objectiveType)
  )
}

/** A copy task that is still not done this long after it was accepted stays `unknown`. */
export const COPY_TASK_GIVE_UP_MS = 24 * 60 * 60_000

/** TikTok's `request_id` is "a string representation of a 64-bit integer": a random positive 63-bit one, as decimal text. */
export function randomRequestId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8))
  let value = 0n
  for (const byte of bytes) {
    value = value * 256n + BigInt(byte)
  }
  // Modulo 2^63 - 1, plus one: uniform enough, always in 1 .. 2^63 - 1.
  return String((value % (2n ** 63n - 1n)) + 1n)
}

const rejectedDuplicate = (
  id: string,
  code: DuplicateEntityCode,
  extra: { adAccountId?: string; retryAfterSeconds?: number } = {},
): AdsEntityDuplicateRow => ({
  id,
  outcome: "rejected",
  adAccountId: extra.adAccountId ?? null,
  copyId: null,
  code,
  ...(extra.retryAfterSeconds === undefined
    ? {}
    : { retryAfterSeconds: extra.retryAfterSeconds }),
})

/**
 * Copies one campaign PAUSED (`operation_status` `DISABLE`, sent explicitly)
 * as a copy task. A create-type call: sent once and never retried; our own
 * `request_id` is stored with the intent before the send (TikTok dedupes the
 * same id for 10 seconds only). An answer with a task id is `accepted`: the
 * reconciliation polls the task and stores the new campaign's id. Whether the
 * campaign type is copyable comes from the campaign's own objective, never
 * from a failed copy.
 */
export const duplicateTiktokEntity: AdsEntityDuplicator = async (
  { workspaceId, level, id, deepCopy },
  { prepared },
) => {
  if (level !== "campaign") {
    return rejectedDuplicate(id, "notSupported")
  }
  // TikTok's copy task carries the whole campaign: a copy of the campaign alone cannot be made, so it is never made by default.
  if (!deepCopy) {
    return rejectedDuplicate(id, "deepCopyRequired")
  }
  const resolved = await resolveBudgetTarget({ workspaceId, level, id })
  if (resolved.state === "refused") {
    return rejectedDuplicate(id, resolved.refusal.code, {
      retryAfterSeconds: resolved.refusal.retryAfterSeconds,
    })
  }
  const { access, advertiserId } = resolved.target
  const read = await chargedTiktokRead({
    access,
    advertiserId,
    endpoint: "campaign/get",
    read: (token) =>
      readTiktokBudgetObject(token, { advertiserId, level: "campaign", id }),
  })
  if ("failure" in read) {
    const refusal = codeOfReportFailure(read.failure)
    return rejectedDuplicate(id, refusal.code, {
      adAccountId: advertiserId,
      retryAfterSeconds: refusal.retryAfterSeconds,
    })
  }
  if (!read.value) {
    return rejectedDuplicate(id, "notFound", { adAccountId: advertiserId })
  }
  if (!isTiktokCampaignCopyable(read.value.objectiveType, new Date())) {
    return rejectedDuplicate(id, "copyNotAvailable", {
      adAccountId: advertiserId,
    })
  }
  const gate = {
    appId: access.appId,
    advertiserId,
    endpoint: "campaign/copy/task/create",
  }
  try {
    await bumpMutationGeneration("tiktok", advertiserId)
  } catch (err) {
    logger.warn({ err, advertiserId }, "Ads change: generation unavailable")
    return rejectedDuplicate(id, "providerUnavailable", {
      adAccountId: advertiserId,
    })
  }
  const reservation = await reserveObjectChange("tiktok", id).catch(
    (err: unknown) => {
      logger.warn({ err, id }, "Ads change: slot unavailable")
      return null
    },
  )
  if (!reservation) {
    return rejectedDuplicate(id, "providerUnavailable", {
      adAccountId: advertiserId,
    })
  }
  if (reservation.kind === "busy") {
    return rejectedDuplicate(id, "tooSoon", {
      adAccountId: advertiserId,
      retryAfterSeconds: reservation.retryAfterSeconds,
    })
  }
  // Counted with the slot held, so a caller that lost the slot never uses up the app's copy limit.
  const charge = await chargeTiktokRequest(gate)
  if (!charge.allowed) {
    await reservation.release().catch(() => undefined)
    return rejectedDuplicate(id, "throttled", {
      adAccountId: advertiserId,
      retryAfterSeconds: charge.retryAfterSeconds,
    })
  }
  const requestId = randomRequestId()
  try {
    if (
      !(await prepared({
        adAccountId: advertiserId,
        vendorRequestId: requestId,
      }))
    ) {
      return rejectedDuplicate(id, "providerUnavailable", {
        adAccountId: advertiserId,
      })
    }
    const task = await createTiktokCampaignCopyTask(access.accessToken, {
      advertiserId,
      campaignId: id,
      requestId,
    })
    if (task.state === "refused") {
      // Code 0 with an ad group error list: TikTok created NOTHING.
      return {
        ...rejectedDuplicate(id, "providerRejected", {
          adAccountId: advertiserId,
        }),
        vendorRequestId: requestId,
      }
    }
    return task.state === "unknown"
      ? {
          id,
          outcome: "unverified",
          adAccountId: advertiserId,
          copyId: null,
          code: "writeUnconfirmed",
          vendorRequestId: requestId,
        }
      : {
          id,
          outcome: "accepted",
          adAccountId: advertiserId,
          copyId: null,
          taskId: task.taskId,
          vendorRequestId: requestId,
        }
  } catch (error) {
    const failure = await outcomeOfSendError(error, gate)
    return failure.kind === "refused"
      ? {
          ...rejectedDuplicate(id, failure.refusal.code, {
            adAccountId: advertiserId,
            retryAfterSeconds: failure.refusal.retryAfterSeconds,
          }),
          vendorRequestId: requestId,
        }
      : {
          id,
          outcome: "unverified",
          adAccountId: advertiserId,
          copyId: null,
          code: "writeUnconfirmed",
          vendorRequestId: requestId,
        }
  } finally {
    await reservation.release().catch(() => undefined)
    await bumpAfter("tiktok", advertiserId)
  }
}

/**
 * One poll of a copy task (never a send): done with the new campaign's id,
 * unproven (a failed task), or still running; a poll that cannot be answered waits for
 * the next run, and a task still open after `COPY_TASK_GIVE_UP_MS` stays
 * `unknown`.
 */
export const reconcileTiktokCopyTask: AdsAcceptedReconciler = async (
  change,
) => {
  const isExpired =
    Date.now() - change.createdAt.getTime() > COPY_TASK_GIVE_UP_MS
  const giveUp = { kind: "unknown", code: "writeUnconfirmed" } as const
  const advertiserId = change.adAccountKey
  if (!(change.vendorTaskId && advertiserId)) {
    return giveUp
  }
  const opened = await tiktokReportingAccessOf(change.workspaceId)
  const owns =
    "access" in opened &&
    opened.access.integration.advertisers.some(
      (advertiser) => advertiser.advertiserId === advertiserId,
    )
  if (!("access" in opened && owns)) {
    return isExpired ? giveUp : { kind: "pending" }
  }
  const taskId = change.vendorTaskId
  const polled = await chargedTiktokRead({
    access: opened.access,
    advertiserId,
    endpoint: "campaign/copy/task/check",
    read: (token) =>
      checkTiktokCampaignCopyTask(token, { advertiserId, taskId }),
  })
  if ("failure" in polled) {
    return isExpired ? giveUp : { kind: "pending" }
  }
  const status = polled.value
  if (status.state === "failed") {
    // The failure words are not verified and a failed task may still have made part of a copy: never "nothing was made".
    return giveUp
  }
  if (status.state === "succeeded") {
    return { kind: "applied", observed: status.campaignId }
  }
  return isExpired ? giveUp : { kind: "pending" }
}
