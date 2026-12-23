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
] as const

export type ConversionScheduleJobType =
  (typeof conversionSchedules)[number]["jobType"]
