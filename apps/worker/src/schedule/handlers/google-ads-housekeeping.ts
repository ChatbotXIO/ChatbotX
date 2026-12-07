import { googleAdsConversionService } from "@chatbotx.io/business"
import { getChildLogger } from "@chatbotx.io/logger"
import { runExclusive } from "../../lib/run-exclusive"
import { runIndependentSteps } from "../../lib/run-independent-steps"

// Below the 10-minute cadence: a crashed holder blocks only the next run.
const LOCK_TTL_SECONDS = 9 * 60

const log = getChildLogger("google-ads-housekeeping")

// Sequential, but a poll failure must not leave stranded work unswept.
const housekeepingSteps = [
  {
    name: "poll",
    run: () => googleAdsConversionService.pollProcessingStatus(),
  },
  { name: "sweep", run: () => googleAdsConversionService.sweepStranded() },
] as const

/** Every 10 minutes: read Data Manager outcomes, then rescue stranded deliveries. */
export const googleAdsHousekeeping = (): Promise<void> =>
  runExclusive(
    "google-ads-housekeeping",
    () =>
      runIndependentSteps(log, "google ads housekeeping", housekeepingSteps),
    LOCK_TTL_SECONDS,
  )

/** Daily: re-read each account's conversion actions and surface revoked grants. */
export const googleAdsSyncSetups = (): Promise<void> =>
  runExclusive("google-ads-sync-setups", () =>
    googleAdsConversionService.syncSetups(),
  )
