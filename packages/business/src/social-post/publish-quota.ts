import { socialPostPublishRepository } from "@chatbotx.io/database/repositories"
import { z } from "zod"
import { logger } from "../logger"
import {
  MESSAGE_QUOTA_EXCEEDED,
  messageUsageService,
} from "../message-usage/service"
import { logSafe } from "./publish-common"

/** The error a target gets when the owner's message quota is used up before it publishes. */
export const SOCIAL_POST_QUOTA_ERROR = {
  category: "quotaExceeded",
  code: MESSAGE_QUOTA_EXCEEDED,
  message:
    "This account does not have the 50 messages a page needs to publish, so it was not published. Upgrade the plan or wait for the next billing period, then publish it again.",
} as const

/** What one charge attempt did: charged now, nothing owed (another caller won), or failed (claim given back). */
export const quotaChargeOutcomeSchema = z.enum(["charged", "failed", "notOwed"])
export type QuotaChargeOutcome = z.infer<typeof quotaChargeOutcomeSchema>

/** The messages one destination costs once it is published (its parts included). */
export const POST_PUBLISH_MESSAGE_COST = 50

/** Whether the owner has the messages one more destination costs (the worker's gate before it publishes). */
export const hasRoomToPublish = (workspaceId: string): Promise<boolean> =>
  messageUsageService.hasRoom(workspaceId, POST_PUBLISH_MESSAGE_COST)

/**
 * The advisory check before publishing `destinations` pages now: 429
 * `postMessageQuotaExceeded` unless the owner has the messages for all of
 * them (two pages: twice {@link POST_PUBLISH_MESSAGE_COST}).
 */
export const assertRoomToPublish = (
  workspaceId: string,
  destinations: number,
): Promise<void> =>
  messageUsageService.assertRoom(
    workspaceId,
    destinations * POST_PUBLISH_MESSAGE_COST,
  )

export interface QuotaChargeTarget {
  id: string
  workspaceId: string
}

/**
 * Charges {@link POST_PUBLISH_MESSAGE_COST} messages for a target that settled
 * `published` (parts included): a post to two pages costs twice that.
 * The durable `quotaChargePending` flag was written in the settling UPDATE; this
 * claims it with a conditional UPDATE (only the winner charges), then charges.
 * A charge that throws gives the claim back so the recovery sweep retries; a
 * crash between claim and charge loses that one charge, never doubles it.
 * Never throws: the target is already published.
 */
export async function chargePublishedTarget(
  target: QuotaChargeTarget,
): Promise<QuotaChargeOutcome> {
  try {
    const claimed = await socialPostPublishRepository.claimQuotaCharge({
      id: target.id,
      workspaceId: target.workspaceId,
    })
    if (!claimed) {
      return "notOwed"
    }
    try {
      await messageUsageService.charge({
        count: POST_PUBLISH_MESSAGE_COST,
        workspaceId: target.workspaceId,
      })
    } catch (err) {
      await socialPostPublishRepository.releaseQuotaCharge({
        id: target.id,
        workspaceId: target.workspaceId,
      })
      throw err
    }
    return "charged"
  } catch (err) {
    logger.error(
      { err: logSafe(err), targetId: target.id },
      "social-post publish: the message quota charge failed, the sweep retries it",
    )
    return "failed"
  }
}

/**
 * Charges the targets the sweep finds still owing, oldest first. Returns how
 * many were charged. A charge throws only when the workspace could not be read
 * (a database outage: a target's workspace cannot be missing, the FK cascades),
 * so the sweep stops at the first failure instead of hammering the database;
 * the next run starts again from the oldest.
 */
export async function sweepPendingQuotaCharges(limit: number): Promise<number> {
  const pending = await socialPostPublishRepository.listPendingQuotaCharges({
    limit,
  })
  let charged = 0
  for (const target of pending) {
    const outcome = await chargePublishedTarget(target)
    if (outcome === "failed") {
      break
    }
    if (outcome === "charged") {
      charged += 1
    }
  }
  return charged
}
