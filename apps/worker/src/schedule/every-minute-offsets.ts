import type { ScheduleJobData } from "@chatbotx.io/worker-config"

/**
 * Second of the minute each every-minute scanner fires at, so they do not all
 * start at :00 (a CPU/DB spike on an idle worker). Jobs that read the minute
 * boundary (`startOfMinute`) or start user-scheduled sends stay on
 * "* * * * *" and are deliberately NOT listed here: enqueueBroadcast,
 * enqueueRecurringBroadcasts, enqueueMarketingMessages, evaluateTriggers,
 * evaluateDateTimeWebhooks.
 */
const EVERY_MINUTE_SECOND_OFFSETS = {
  // Smallest offsets for the two deadline-driven jobs. Both already act up to
  // a minute after the deadline (it falls on an arbitrary second), so this
  // adds at most 2 s / 4 s to how late an overdue order expires or an overdue
  // leaderboard finishes.
  expireUnpaidOrders: 2,
  finishOverdueLeaderboards: 4,
  // Reads campaigns in status "sending", which the steps queued by
  // enqueueMarketingMessages (kept at :00) set. Running a few seconds later
  // lets a fast step land first; no ordering is required or guaranteed.
  dispatchMarketingMessages: 8,
  materializeSocialPostRecurrences: 12,
  scanSocialPostFeeds: 14,
  scanAbandonedCarts: 16,
  dispatchConversationIntelligence: 17,
  repairPendingAdClicks: 18,
  reconcileBroadcasts: 20,
  dispatchProfileSnapshots: 24,
  scanCoexistRuns: 28,
  scanContactScans: 32,
  scanChannelPostSyncs: 34,
  scanAiHandoverBulkRuns: 36,
  scanContactSyncRuns: 38,
  finalizeBroadcasts: 40,
  refreshSocialAccountTokens: 42,
  finalizeMarketingMessages: 44,
  enqueueSocialPostTargets: 46,
  reconcileMetaCatalogSyncs: 48,
  recoverSocialPostTargets: 50,
  pollSmtpInboxes: 52,
  sweepConnectLinks: 54,
  adsConversionPendingRedrive: 56,
  adsSyncScan: 30,
  adsLeadRolloutController: 23,
  adsLeadReceiptScan: 27,
  adsLeadSignalSweep: 35,
  adsLeadExport: 53,
  adsChangeRecovery: 26,
  adsCreateDispatch: 22,
  reconcileStaleAiMediaJobs: 58,
  scanAiSeriesRuns: 6,
  expireAiSeriesApprovals: 10,
} as const satisfies Partial<Record<keyof typeof ScheduleJobData, number>>

// Job names (the values call sites pass) that have an offset. Intersecting with
// the table keys makes a name/key mismatch a compile error, not a lookup miss.
type SpreadEveryMinuteJob = keyof typeof EVERY_MINUTE_SECOND_OFFSETS &
  (typeof ScheduleJobData)[keyof typeof ScheduleJobData]

/** BullMQ cron (cron-parser) reads a 6-field pattern as seconds-first. */
export const everyMinuteAtOffset = (job: SpreadEveryMinuteJob): string =>
  `${EVERY_MINUTE_SECOND_OFFSETS[job]} * * * * *`
