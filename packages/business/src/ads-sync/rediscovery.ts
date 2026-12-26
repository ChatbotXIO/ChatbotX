import { advertisingDiscoveryRepository } from "@chatbotx.io/database/repositories"
import { logger } from "../logger"
import { adsSyncException } from "./errors"
import { isAdsSyncEnabled } from "./keys"
import type { RediscoverAdAccountsResult } from "./schema"

/** A person asking to list the ad accounts again waits this long between two requests of a workspace. */
export const MANUAL_REDISCOVERY_COOLDOWN_MS = 5 * 60_000

/**
 * `ads.rediscoverAdAccounts`: lists the workspace's ad accounts again and
 * replans its sync, queued (the minute scanner starts it). A person's request
 * has a cooldown; a reconnect or a change of the account selection asks with
 * `cooldownMs: null`. A listing already running runs once more after it ends.
 * Kept apart from the adapters so connection and settings services can call it.
 */
export async function requestRediscovery(input: {
  workspaceId: string
  cooldownMs: number | null
  now?: Date
}): Promise<RediscoverAdAccountsResult> {
  if (!isAdsSyncEnabled()) {
    throw adsSyncException("syncDisabled")
  }
  const now = input.now ?? new Date()
  const requestResult = await advertisingDiscoveryRepository.requestRediscovery(
    { workspaceId: input.workspaceId, now, cooldownMs: input.cooldownMs },
  )
  switch (requestResult.kind) {
    case "noConnection":
      throw adsSyncException("noAdsConnection")
    case "cooldown":
      throw adsSyncException("rediscoveryCooldown", {
        retryAfterSeconds: requestResult.retryAfterSeconds,
      })
    case "queued":
      return {
        status: "queued",
        nextAllowedRediscoveryAt: new Date(
          now.getTime() + MANUAL_REDISCOVERY_COOLDOWN_MS,
        ).toISOString(),
      }
    default:
      return requestResult satisfies never
  }
}

/**
 * The automatic rediscovery after a reconnect or an account-selection change:
 * never throws (the caller's own write already succeeded); the six-hourly
 * discovery catches up when this one is not queued.
 */
export async function requestRediscoveryAfterChange(
  workspaceId: string,
): Promise<void> {
  if (!isAdsSyncEnabled()) {
    return
  }
  try {
    await requestRediscovery({ workspaceId, cooldownMs: null })
  } catch (err) {
    logger.warn(
      { err, workspaceId },
      "Ads rediscovery after a connection change was not queued",
    )
  }
}
