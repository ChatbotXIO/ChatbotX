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
    jobType: ScheduleJobData.adsCreateDispatch,
    // The create outbox: hands the queue every request that was accepted but not dispatched, and every request whose next look is due.
    pattern: everyMinuteAtOffset(ScheduleJobData.adsCreateDispatch),
    lockName: "ads-create-dispatch",
    lockTtlSeconds: 50,
  },
  {
    jobType: ScheduleJobData.adsStagedChangeHousekeeping,
    // Marks staged changes nobody decided in 7 days as expired and settles approvals left half way; bounded per run. An expired change cannot be approved before this runs either.
    pattern: "*/10 * * * *",
    lockName: "ads-staged-change-housekeeping",
    lockTtlSeconds: 5 * SECONDS_PER_MINUTE,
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
  {
    jobType: ScheduleJobData.adsAttentionScan,
    // Every 2 minutes: the health scanner takes due accounts for 90 s; the due index carries the rest.
    pattern: "*/2 * * * *",
    lockName: "ads-attention-scan",
    lockTtlSeconds: 2 * SECONDS_PER_MINUTE,
  },
  {
    jobType: ScheduleJobData.adsAttentionWebhookDispatch,
    // Every 15 seconds (a seconds field): hands attention transitions to webhooks within a 10 s budget.
    pattern: "*/15 * * * * *",
    lockName: "ads-attention-webhook-dispatch",
    lockTtlSeconds: 14,
  },
] as const

export type ConversionScheduleJobType =
  (typeof conversionSchedules)[number]["jobType"]
