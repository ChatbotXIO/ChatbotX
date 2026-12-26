import { ScheduleJobData } from "@chatbotx.io/worker-config"
import { everyMinuteAtOffset } from "./every-minute-offsets"

const SECONDS_PER_MINUTE = 60

/**
 * When each Conversions maintenance job runs and the lock it holds. Data only,
 * so registering the schedulers does not load the jobs; `handlers/conversions`
 * maps each `jobType` to what it runs.
 */
export const conversionSchedules = [
  {
    jobType: ScheduleJobData.conversionStatsRollup,
    pattern: "*/5 * * * *",
    lockName: "conversion-stats-rollup",
    lockTtlSeconds: 4 * SECONDS_PER_MINUTE,
  },
  {
    jobType: ScheduleJobData.conversionHousekeeping,
    pattern: "20 4 * * *",
    lockName: "conversion-housekeeping",
    lockTtlSeconds: 2 * 60 * SECONDS_PER_MINUTE,
  },
  {
    jobType: ScheduleJobData.conversionHistoryBackfill,
    pattern: "*/10 * * * *",
    lockName: "conversion-history-backfill",
    lockTtlSeconds: 9 * SECONDS_PER_MINUTE,
  },
  {
    jobType: ScheduleJobData.adsConversionPendingRedrive,
    pattern: everyMinuteAtOffset(ScheduleJobData.adsConversionPendingRedrive),
    lockName: "ads-conversion-pending-redrive",
    lockTtlSeconds: 50,
  },
  {
    jobType: ScheduleJobData.adsAttributionFactRetention,
    pattern: "50 4 * * *",
    lockName: "ads-attribution-fact-retention",
    lockTtlSeconds: 50 * SECONDS_PER_MINUTE,
  },
  {
    jobType: ScheduleJobData.adsSyncScan,
    pattern: everyMinuteAtOffset(ScheduleJobData.adsSyncScan),
    lockName: "ads-sync-scan",
    lockTtlSeconds: 50,
  },
  {
    jobType: ScheduleJobData.adsChangeRecovery,
    // Reads back ad changes whose answer was lost (never sends); a run is bounded and the rest waits for the next.
    pattern: everyMinuteAtOffset(ScheduleJobData.adsChangeRecovery),
    lockName: "ads-change-recovery",
    lockTtlSeconds: 50,
  },
  {
    jobType: ScheduleJobData.adsChangeRetention,
    pattern: "20 5 * * *",
    lockName: "ads-change-retention",
    lockTtlSeconds: 20 * SECONDS_PER_MINUTE,
  },
  {
    jobType: ScheduleJobData.adsSyncMaintenance,
    // Hourly: it drains its backlog within a 20 minute budget and leaves the rest to the next run.
    pattern: "40 * * * *",
    lockName: "ads-sync-maintenance",
    lockTtlSeconds: 40 * SECONDS_PER_MINUTE,
  },
] as const

export type ConversionScheduleJobType =
  (typeof conversionSchedules)[number]["jobType"]
