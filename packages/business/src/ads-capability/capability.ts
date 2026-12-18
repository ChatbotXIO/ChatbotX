import {
  classifyAdsProviderError,
  FacebookAdsException,
} from "@chatbotx.io/integration-facebook-ads"
import { adsReconnectRequiredException } from "../errors"
import { logger } from "../logger"

/**
 * What a person gets when they start an action on an ad network: `available`
 * (or not known to be otherwise), `reconnect` (the network asked for a
 * permission the connection lacks) or `pending` (our app is not approved for
 * it yet).
 */
export const adsCapabilities = ["available", "reconnect", "pending"] as const
export type AdsCapability = (typeof adsCapabilities)[number]

export const adsActions = [
  "createMessagingAd",
  "setMessagingAdStatus",
  "createRetargetAudience",
  "listPartnershipContent",
  "createPartnershipAd",
] as const
export type AdsAction = (typeof adsActions)[number]

/**
 * What a person gets when they start to connect an ad network the platform has
 * no approved app for: `pending` (nothing is called), else `available`.
 */
export const networkCapabilities = ["available", "pending"] as const

/** Graph `100/33`: the object is missing or the person cannot access it (an ad account they have no access to), not a missing grant. */
const GRAPH_OBJECT_INACCESSIBLE_KEY = "100/33"

/**
 * What Meta's own answer to a failed call says. Anything unknown is
 * `available`, so a working connection is never asked to reconnect.
 */
export const metaAdsCapability = (error: unknown): AdsCapability => {
  if (
    error instanceof FacebookAdsException &&
    `${error.code}/${error.subCode}` === GRAPH_OBJECT_INACCESSIBLE_KEY
  ) {
    return "available"
  }
  switch (classifyAdsProviderError(error).category) {
    case "tokenInvalid":
    case "permissionMissing":
      return "reconnect"
    // Code 10 cannot be told from a user-level denial, so this is a best guess: only reported, never acted on.
    case "accessTierLimited":
      return "pending"
    default:
      return "available"
  }
}

/**
 * Classifies a failed Meta write and logs, at warn level, what the capability
 * check would not answer `available` for. Returns the classification so a
 * caller that acts on it classifies once.
 */
export const reportMetaAdsCapability = (
  action: AdsAction,
  error: unknown,
): AdsCapability => {
  const capability = metaAdsCapability(error)
  if (capability !== "available") {
    logger.warn(
      { network: "meta", action, capability },
      "ads capability check would not answer available",
    )
  }
  return capability
}

/**
 * For a failed Meta call: reports the capability answer, then asks for a
 * reconnect (`adsReconnectRequired`) when Meta's own error says a permission
 * is missing or the token is invalid. Any other error is left to the caller
 * to rethrow unchanged.
 */
export const throwIfMetaReconnectRequired = (
  action: AdsAction,
  error: unknown,
): void => {
  if (reportMetaAdsCapability(action, error) === "reconnect") {
    throw adsReconnectRequiredException("meta")
  }
}
