import { redriveStalePendingAdsConversionEvents } from "@chatbotx.io/business/ads-conversion/pending-redrive"
import { runConversionHistoryBackfill } from "@chatbotx.io/business/conversions/history-backfill"
import { runConversionHousekeeping } from "@chatbotx.io/business/conversions/stats-housekeeping"
import { rollupDirtyConversionDays } from "@chatbotx.io/business/conversions/stats-rollup"
import {
  pruneConversionWorkingTables,
  pruneIdempotencyKeys,
} from "@chatbotx.io/business/conversions/working-table-prune"
import { importService } from "@chatbotx.io/business/import"
import { sweepStrandedMetaCapiEvents } from "@chatbotx.io/business/meta-conversions/housekeeping"
import { getChildLogger } from "@chatbotx.io/logger"
import { runExclusive } from "../../lib/run-exclusive"
import { runIndependentSteps } from "../../lib/run-independent-steps"

const SECONDS_PER_MINUTE = 60

const log = getChildLogger("conversions-schedule")

/** Every minute: re-enqueue stale pending Auto send events whose job is gone. */
export const adsConversionPendingRedrive = (): Promise<void> =>
  runExclusive(
    "ads-conversion-pending-redrive",
    () => redriveStalePendingAdsConversionEvents(),
    50,
  )

/** Every 5 minutes: recompute the stat rows of the workspace-days that changed. */
export const conversionStatsRollup = (): Promise<void> =>
  runExclusive(
    "conversion-stats-rollup",
    () => rollupDirtyConversionDays(),
    4 * SECONDS_PER_MINUTE,
  )

/** Every 10 minutes until both stores are copied: the one-off history backfill. */
export const conversionHistoryBackfill = (): Promise<void> =>
  runExclusive(
    "conversion-history-backfill",
    () => runConversionHistoryBackfill(),
    9 * SECONDS_PER_MINUTE,
  )

/** Daily: fold stat days older than 13 months into months, delete past 10 years. */
export const conversionHousekeeping = (): Promise<void> =>
  runExclusive(
    "conversion-housekeeping",
    () => runConversionHousekeeping(),
    2 * 60 * SECONDS_PER_MINUTE,
  )

/** The steps of one maintenance run, in order; each is independent of the others. */
const maintenanceSteps = [
  { name: "sweepStranded", run: () => sweepStrandedMetaCapiEvents() },
  {
    name: "recoverStalledImports",
    run: () => importService.recoverStalledConversionEventImports(),
  },
  { name: "pruneWorkingTables", run: () => pruneConversionWorkingTables() },
  { name: "pruneIdempotencyKeys", run: () => pruneIdempotencyKeys() },
] as const

/**
 * Every 10 minutes (the `metaCapiHousekeeping` job, and its `meta-capi-housekeeping`
 * lock, keep their stored names): rescue stranded, expired and orphaned Meta CAPI
 * sends, re-queue the conversion imports no worker is running (a lost job, a dead
 * worker), and delete terminal working-table rows past their window (gated: see
 * `pruneConversionWorkingTables`) and the replay keys past the longest window a
 * replay could still be sent in. A failing step does not skip the ones after it.
 */
export const conversionsMaintenance = (): Promise<void> =>
  runExclusive(
    "meta-capi-housekeeping",
    () => runIndependentSteps(log, "conversions maintenance", maintenanceSteps),
    9 * SECONDS_PER_MINUTE,
  )
