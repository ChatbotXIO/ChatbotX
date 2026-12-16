import {
  type AdsBusinessUseCase,
  type AdsProviderErrorCategory,
  classifyAdsProviderError,
  throttleUseCaseOf,
} from "@chatbotx.io/integration-facebook-ads"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/**
 * What a Meta call is made against. Ad-account calls are limited per account and
 * business use case; the `me/adaccounts` list has no account yet and is limited
 * per user token, so it is keyed by its source.
 */
type AdsThrottleTarget =
  | {
      kind: "account"
      adAccountId: string
      /** The bucket the call is expected to count against. */
      businessUseCase: AdsBusinessUseCase
    }
  | { kind: "source"; sourceId: string }

type AdsThrottleInput = {
  target: AdsThrottleTarget
}

export type AdsThrottleGate = "account" | "app"

const DEFAULT_GATE_SECONDS = 5 * 60
// A hint from Meta is honoured up to here; a bad header must not park a key for days.
const MAX_GATE_SECONDS = 60 * 60

// The key names the network so another network can share the store later.
const APP_KEY = "ads:throttle:meta:app"

const targetKey = (
  target: AdsThrottleTarget,
  businessUseCase?: AdsBusinessUseCase,
): string =>
  target.kind === "account"
    ? `ads:throttle:meta:${businessUseCase ?? target.businessUseCase}:act:${target.adAccountId}`
    : `ads:throttle:meta:src:${target.sourceId}`

/** Which throttle gate (app wins) is currently set for this call, if any. Check before every Meta call on the reporting path. */
export async function findAdsThrottleGate(
  input: AdsThrottleInput,
): Promise<AdsThrottleGate | null> {
  const scoped = targetKey(input.target)
  try {
    const found = await distributedStore.getAll<true>([APP_KEY, scoped])
    if (found[APP_KEY]) {
      return "app"
    }
    return found[scoped] ? "account" : null
  } catch (err) {
    // A gate is protection, not a dependency: Redis down must not block reads.
    logger.warn({ err }, "Ads throttle gate lookup failed")
    return null
  }
}

const GATE_KEY_BY_CATEGORY: Partial<
  Record<
    AdsProviderErrorCategory,
    (input: AdsThrottleInput & { error: unknown }) => string
  >
> = {
  // The bucket Meta names wins over the one the caller expected.
  accountThrottled: ({ target, error }) =>
    targetKey(target, throttleUseCaseOf(error)),
  appThrottled: () => APP_KEY,
}

/**
 * Opens the gate a Meta throttle answer calls for, for `retryAfterSeconds`
 * (default 5 min). A no-op for every other error.
 */
export async function openAdsThrottleGate(
  input: AdsThrottleInput & { error: unknown },
): Promise<void> {
  const { category, retryAfterSeconds } = classifyAdsProviderError(input.error)
  const keyFor = GATE_KEY_BY_CATEGORY[category]
  if (!keyFor) {
    return
  }
  const seconds = Math.min(
    Math.max(1, Math.ceil(retryAfterSeconds ?? DEFAULT_GATE_SECONDS)),
    MAX_GATE_SECONDS,
  )
  try {
    await distributedStore.put(keyFor(input), true, seconds)
  } catch (err) {
    logger.warn({ err }, "Ads throttle gate write failed")
  }
}
