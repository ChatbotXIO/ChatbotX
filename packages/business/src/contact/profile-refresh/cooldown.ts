import { distributedStore } from "@chatbotx.io/redis" // packages/redis/src/index.ts:15
import { logger } from "../../logger"
import { FULL_NAME_LOOKUP_CLAIM_SECONDS } from "./rules"

export const PROFILE_REFRESH_COOLDOWN_SECONDS = 5 * 60 // owner decision

const cooldownKey = (contactInboxId: string) =>
  `contact-profile-refresh:cooldown:${contactInboxId}`

/**
 * Best-effort: a Redis error is logged at `warn` and treated as "not cooling
 * down" so a transient Redis outage never blocks a legitimate profile fetch.
 */
export const isContactProfileRefreshCoolingDown = async (
  contactInboxId: string,
): Promise<boolean> => {
  try {
    return await distributedStore.exists(cooldownKey(contactInboxId)) // distributed-store.ts:60
  } catch (error) {
    logger.warn(
      { err: error, contactInboxId },
      "isContactProfileRefreshCoolingDown: Redis check failed, treating as not cooling down",
    )
    return false
  }
}

/**
 * Best-effort: a Redis error is logged at `warn` and ignored — the caller's
 * outcome does not change because the cooldown marker failed to write.
 */
export const startContactProfileRefreshCooldown = async (
  contactInboxId: string,
): Promise<void> => {
  try {
    await distributedStore.setNumber(
      cooldownKey(contactInboxId),
      Date.now(),
      PROFILE_REFRESH_COOLDOWN_SECONDS,
    ) // distributed-store.ts:310
  } catch (error) {
    logger.warn(
      { err: error, contactInboxId },
      "startContactProfileRefreshCooldown: Redis write failed",
    )
  }
}

const fullNameLookupClaimKey = (contactInboxId: string) =>
  `contact-profile-refresh:full-name:${contactInboxId}`

/**
 * Takes the once-a-day right to look a contact's full name up, atomically
 * (`SET NX EX`), before the channel is called, so concurrent opens and retries
 * share one lookup. Unlike the cooldown, a Redis error here means "no": the
 * channel is not called without the claim, so an outage never turns into a
 * lookup on every open. Logged at `warn`.
 */
export const claimFullNameLookup = async (
  contactInboxId: string,
): Promise<boolean> => {
  try {
    return await distributedStore.setNumberIfNotExists(
      fullNameLookupClaimKey(contactInboxId),
      Date.now(),
      FULL_NAME_LOOKUP_CLAIM_SECONDS,
    )
  } catch (error) {
    logger.warn(
      { err: error, contactInboxId },
      "claimFullNameLookup: Redis claim failed, skipping the full-name lookup",
    )
    return false
  }
}
