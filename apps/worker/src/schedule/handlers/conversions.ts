import { adsAttentionService } from "@chatbotx.io/business/ads-attention"
import { redriveStalePendingAdsConversionEvents } from "@chatbotx.io/business/ads-conversion/pending-redrive"
import { dispatchDueCreateRequests } from "@chatbotx.io/business/ads-create"
import {
  purgeExpiredAdsChanges,
  reconcileAcceptedChanges,
  recoverAdsChangeRequests,
  runStagedChangeHousekeeping,
} from "@chatbotx.io/business/ads-entity-management"
import { runAdsLeadBackfill } from "@chatbotx.io/business/ads-lead/backfill"
import {
  runAdsLeadErasureReconcile,
  runAdsLeadIdentityBackfill,
} from "@chatbotx.io/business/ads-lead/maintenance"
import { runLeadSignalSweep } from "@chatbotx.io/business/ads-lead-signal/sender"
import { adsSyncService } from "@chatbotx.io/business/ads-sync"
import { runConversionHistoryBackfill } from "@chatbotx.io/business/conversions/history-backfill"
import { runConversionHousekeeping } from "@chatbotx.io/business/conversions/stats-housekeeping"
import { rollupDirtyConversionDays } from "@chatbotx.io/business/conversions/stats-rollup"
import {
  pruneConversionWorkingTables,
  pruneIdempotencyKeys,
} from "@chatbotx.io/business/conversions/working-table-prune"
import { importService } from "@chatbotx.io/business/import"
import { sweepStrandedMetaCapiEvents } from "@chatbotx.io/business/meta-conversions/housekeeping"
import { sweepStrandedTiktokEvents } from "@chatbotx.io/business/tiktok-events/housekeeping"
import { getChildLogger } from "@chatbotx.io/logger"
import {
  type ScheduleJobData as ScheduleJob,
  ScheduleJobData,
} from "@chatbotx.io/worker-config"
import { resolveLeadConsentTemplates } from "../../integration/handlers/google-ads/resolve-lead-consent-templates"
import { runAdsLeadReceiptScan } from "../../integration/handlers/lead-ads/receipt-scanner"
import { runExclusive } from "../../lib/run-exclusive"
import { runIndependentSteps } from "../../lib/run-independent-steps"
import {
  type ConversionScheduleJobType,
  conversionSchedules,
} from "../conversion-schedules"
import { adsAttributionFactRetention } from "./ads-attribution-fact-retention"
import {
  runAdsLeadExportJob,
  runAdsLeadRecoveryJob,
  runAdsLeadRetentionJob,
} from "./ads-lead-features"
import { runAdsLeadRolloutControllerJob } from "./ads-lead-rollout"

const SECONDS_PER_MINUTE = 60
const ADS_LEAD_BACKFILL_BUDGET_MILLISECONDS = 4 * SECONDS_PER_MINUTE * 1000
const ADS_LEAD_MAINTENANCE_BUDGET = {
  maxMilliseconds: 4 * SECONDS_PER_MINUTE * 1000,
}

const log = getChildLogger("conversions-schedule")

/** The hourly ads maintenance: the sync's retention, then the attention items' (a failing step does not skip the other). */
const adsMaintenanceSteps = [
  { name: "adsSync", run: () => adsSyncService.maintain() },
  { name: "adsAttention", run: () => adsAttentionService.maintain() },
] as const

/** The every-minute ads change look-back: requests whose answer was lost, then changes the network accepted and applies later (a failing step does not skip the other). */
const adsChangeRecoverySteps = [
  { name: "recoverRequests", run: () => recoverAdsChangeRequests() },
  { name: "reconcileAccepted", run: () => reconcileAcceptedChanges() },
] as const

/** What each scheduled Conversions job runs; its timing and lock are in `conversion-schedules`. */
const runByJob = {
  [ScheduleJobData.conversionStatsRollup]: rollupDirtyConversionDays,
  [ScheduleJobData.conversionHousekeeping]: runConversionHousekeeping,
  [ScheduleJobData.conversionHistoryBackfill]: runConversionHistoryBackfill,
  [ScheduleJobData.adsConversionPendingRedrive]:
    redriveStalePendingAdsConversionEvents,
  [ScheduleJobData.adsAttributionFactRetention]: adsAttributionFactRetention,
  [ScheduleJobData.adsSyncScan]: () => adsSyncService.scan(),
  [ScheduleJobData.adsSyncMaintenance]: () =>
    runIndependentSteps(log, "ads sync maintenance", adsMaintenanceSteps),
  [ScheduleJobData.adsLeadBackfill]: () =>
    runAdsLeadBackfill({
      maxMilliseconds: ADS_LEAD_BACKFILL_BUDGET_MILLISECONDS,
    }),
  [ScheduleJobData.adsLeadRolloutController]: () =>
    runAdsLeadRolloutControllerJob(),
  [ScheduleJobData.adsLeadReceiptScan]: () => runAdsLeadReceiptScan(),
  [ScheduleJobData.adsLeadSignalSweep]: () =>
    runLeadSignalSweep(Date.now, {
      resolveConsentTemplates: resolveLeadConsentTemplates,
    }),
  [ScheduleJobData.adsLeadIdentityBackfill]: () =>
    runAdsLeadIdentityBackfill(ADS_LEAD_MAINTENANCE_BUDGET),
  [ScheduleJobData.adsLeadErasureReconcile]: () =>
    runAdsLeadErasureReconcile(ADS_LEAD_MAINTENANCE_BUDGET),
  [ScheduleJobData.adsLeadExport]: () => runAdsLeadExportJob(),
  [ScheduleJobData.adsLeadRecovery]: () => runAdsLeadRecoveryJob(),
  [ScheduleJobData.adsLeadRetention]: () => runAdsLeadRetentionJob(),
  [ScheduleJobData.adsChangeRecovery]: () =>
    runIndependentSteps(log, "ads change recovery", adsChangeRecoverySteps),
  [ScheduleJobData.adsChangeRetention]: () => purgeExpiredAdsChanges(),
  [ScheduleJobData.adsStagedChangeHousekeeping]: () =>
    runStagedChangeHousekeeping(),
  [ScheduleJobData.adsCreateDispatch]: () => dispatchDueCreateRequests(),
  [ScheduleJobData.adsAttentionScan]: () => adsAttentionService.scanHealth(),
  [ScheduleJobData.adsAttentionWebhookDispatch]: () =>
    adsAttentionService.dispatchWebhooks(),
} satisfies Record<ConversionScheduleJobType, () => Promise<unknown>>

export const isConversionScheduleJob = (
  job: ScheduleJob,
): job is Extract<ScheduleJob, { type: ConversionScheduleJobType }> =>
  Object.hasOwn(runByJob, job.type)

export const dispatchConversionSchedule = async (
  jobType: ConversionScheduleJobType,
): Promise<void> => {
  const schedule = conversionSchedules.find((item) => item.jobType === jobType)
  if (!schedule) {
    return
  }
  await runExclusive(
    schedule.lockName,
    () => runByJob[jobType](),
    schedule.lockTtlSeconds,
  )
}

/** The steps of one maintenance run, in order; each is independent of the others. */
const maintenanceSteps = [
  { name: "sweepStranded", run: () => sweepStrandedMetaCapiEvents() },
  { name: "sweepStrandedTiktok", run: () => sweepStrandedTiktokEvents() },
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
 * sends and stranded TikTok sends, re-queue the conversion imports no worker is running (a lost job, a dead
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
