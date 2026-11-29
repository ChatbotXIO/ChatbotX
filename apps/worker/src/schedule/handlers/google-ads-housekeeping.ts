import { googleAdsConversionService } from "@chatbotx.io/business"
import { getChildLogger } from "@chatbotx.io/logger"
import { runExclusive } from "../../lib/run-exclusive"

const log = getChildLogger("google-ads-housekeeping")
/** Every 10 minutes: read Data Manager outcomes, then rescue stranded deliveries. */
export const googleAdsHousekeeping = (): Promise<void> =>
  runExclusive("google-ads-housekeeping", async () => {
    // Sequential, but a poll failure must not leave stranded work unswept.
    const failures: unknown[] = []
    const steps: Record<string, () => Promise<void>> = {
      poll: () => googleAdsConversionService.pollProcessingStatus(),
      sweep: () => googleAdsConversionService.sweepStranded(),
    }
    for (const [step, run] of Object.entries(steps)) {
      try {
        await run()
      } catch (err) {
        log.error({ err, step }, "google ads housekeeping step failed")
        failures.push(err)
      }
    }
    if (failures.length > 0) {
      throw failures[0]
    }
  })

/** Daily: re-read each account's conversion actions and surface revoked grants. */
export const googleAdsSyncSetups = (): Promise<void> =>
  runExclusive("google-ads-sync-setups", () =>
    googleAdsConversionService.syncSetups(),
  )
