import {
  adsLeadConsumerName,
  markAdsLeadScannerReady,
  startAdsLeadHeartbeat,
} from "@chatbotx.io/business/ads-lead/heartbeat"
import {
  queueNames,
  ScheduleJobData,
  scheduleQueue,
} from "@chatbotx.io/worker-config"
import { type Job, Queue } from "bullmq"
import { createQueueWorker } from "../lib/create-queue-worker"
import { logger } from "../lib/logger"
import { runJobWithAuditContext } from "../lib/run-job-with-audit-context"
import { runWorker } from "../lib/shutdown"
import {
  clearExpiredReplyWatchOutcomes,
  recoverStaleReplyWatches,
} from "../meta-business-agent/reply-watch-sweeps"
import { reconcileStaleAiMediaJobs } from "../post-studio/reconcile-stale-jobs"
import { recoverTemporaryFiles } from "../temporary-file/recovery"
import { purgeTemporaryFiles } from "../temporary-file/retention"
import {
  cleanupTriggerExecutions,
  scanDateTimeTriggers,
} from "../trigger/datetime-trigger-scanner"
import {
  cleanupWebhookExecutions,
  scanDateTimeWebhooks,
} from "../webhook/datetime-webhook-scanner"
import { clearExpiredSupportAccess } from "./handlers/clear-expired-support-access"
import {
  conversionsMaintenance,
  dispatchConversionSchedule,
  isConversionScheduleJob,
} from "./handlers/conversions"
import { dispatchMarketingMessages } from "./handlers/dispatch-marketing-messages"
import { dispatchProfileSnapshots } from "./handlers/dispatch-profile-snapshots"
import { enqueueBroadcast } from "./handlers/enqueue-broadcast"
import { enqueueMarketingMessages } from "./handlers/enqueue-marketing-messages"
import { enqueueRecurringBroadcasts } from "./handlers/enqueue-recurring-broadcasts"
import { enqueueSocialPostTargets } from "./handlers/enqueue-social-post-targets"
import { expireAiSeriesApprovals } from "./handlers/expire-ai-series-approvals"
import { expireUnpaidOrders } from "./handlers/expire-unpaid-orders"
import { finalizeBroadcasts } from "./handlers/finalize-broadcasts"
import { finalizeMarketingMessages } from "./handlers/finalize-marketing-messages"
import {
  googleAdsHousekeeping,
  googleAdsSyncSetups,
} from "./handlers/google-ads-housekeeping"
import {
  finishOverdueLeaderboards,
  maintainLeaderboardRankings,
} from "./handlers/leaderboard-schedules"
import { maintainChannelPostMetricPartitions } from "./handlers/maintain-channel-post-metric-partitions"
import { maintainLeaderboardPartitions } from "./handlers/maintain-leaderboard-partitions"
import { maintainMacPartitions } from "./handlers/maintain-mac-partitions"
import { materializeRecurringBroadcasts } from "./handlers/materialize-recurring-broadcasts"
import { materializeSocialPostRecurrences } from "./handlers/materialize-social-post-recurrences"
import { runPlatformAiChargeSweep } from "./handlers/platform-ai-charge-sweep"
import { pollSmtpInboxes } from "./handlers/poll-smtp-inboxes"
import { prepareBroadcast } from "./handlers/prepare-broadcast"
import { processBroadcastContacts } from "./handlers/process-broadcast-contacts"
import { purgeAutomationThrottle } from "./handlers/purge-automation-throttle"
import { purgeBroadcasts } from "./handlers/purge-broadcasts"
import { purgeCoexistStaging } from "./handlers/purge-coexist-staging"
import { purgeCommentAutomationEvents } from "./handlers/purge-comment-automation-events"
import { purgeDeletedUsers } from "./handlers/purge-deleted-users"
import { purgeDraftBroadcastRecipients } from "./handlers/purge-draft-broadcast-recipients"
import { purgeErrorLogs } from "./handlers/purge-error-logs"
import { purgeExpiredCallRecordings } from "./handlers/purge-expired-call-recordings"
import { purgeExpiredConnectSessions } from "./handlers/purge-expired-connect-sessions"
import { purgeExpiredContactExports } from "./handlers/purge-expired-contact-exports"
import { purgeExpiredOAuthTokens } from "./handlers/purge-expired-oauth-tokens"
import { purgeInboundWebhookRequests } from "./handlers/purge-inbound-webhook-requests"
import { purgePlatformAiUsage } from "./handlers/purge-platform-ai-usage"
import { purgeWhatsappSignupSessions } from "./handlers/purge-whatsapp-signup-sessions"
import { purgeWorkspaces } from "./handlers/purge-workspaces"
import { reconcileBroadcasts } from "./handlers/reconcile-broadcasts"
import {
  dispatchConversationIntelligence,
  reconcileConversationIntelligence,
} from "./handlers/reconcile-conversation-intelligence"
import { reconcileMetaCatalogSyncs } from "./handlers/reconcile-meta-catalog-syncs"
import { reconcileTenants } from "./handlers/reconcile-tenants"
import { recoverSocialPostTargets } from "./handlers/recover-social-post-targets"
import { redispatchInboundWebhookRequests } from "./handlers/redispatch-inbound-webhook-requests"
import { redispatchTemplateJobs } from "./handlers/redispatch-template-jobs"
import { refreshChannelTokens } from "./handlers/refresh-channel-tokens"
import { refreshLicense } from "./handlers/refresh-license"
import { refreshSocialAccountTokens } from "./handlers/refresh-social-account-tokens"
import { registerSchedules } from "./handlers/register-schedules"
import { repairPendingAdClicks } from "./handlers/repair-pending-ad-clicks"
import { requeueStuckMediaNormalize } from "./handlers/requeue-stuck-media-normalize"
import { scanAbandonedCarts } from "./handlers/scan-abandoned-carts"
import { scanAiHandoverBulkRuns } from "./handlers/scan-ai-handover-bulk-runs"
import { scanAiSeriesRuns } from "./handlers/scan-ai-series-runs"
import { scanAppointmentReminders } from "./handlers/scan-appointment-reminders"
import { scanChannelPostSyncs } from "./handlers/scan-channel-post-syncs"
import { scanCoexistRuns } from "./handlers/scan-coexist-runs"
import { scanContactScans } from "./handlers/scan-contact-scans"
import { scanContactSyncRuns } from "./handlers/scan-contact-sync-runs"
import { scanSmartDelay } from "./handlers/scan-smart-delay"
import { scanSocialPostFeeds } from "./handlers/scan-social-post-feeds"
import { sweepConnectLinksJob } from "./handlers/sweep-connect-links"
import { sweepStaleWhatsappCalls } from "./handlers/sweep-stale-whatsapp-calls"
import { sweepWebhookDeliveries } from "./handlers/sweep-webhook-deliveries"
import { syncDeploymentQuota } from "./handlers/sync-deployment-quota"
import { syncUserQuota } from "./handlers/sync-user-quota"
import { teardownExpiredTrial } from "./handlers/teardown-expired-trial"
import { unsubscribeExpiredTrials } from "./handlers/unsubscribe-expired-trials"

async function startScheduleWorker() {
  if (scheduleQueue instanceof Queue) {
    // A registration failure must not take the shared process down: the
    // consumers below still serve already-registered schedules.
    try {
      await registerSchedules()
      logger.info("Schedules registered")
    } catch (err) {
      logger.error({ err }, "Error registering schedules")
    }
  }

  // This process runs the receipt scanner, and the rollout controller may rely on it.
  markAdsLeadScannerReady()
  startAdsLeadHeartbeat("worker")
  createQueueWorker(
    queueNames.enum.schedule,
    async (job: Job<ScheduleJobData>, token?: string) =>
      runJobWithAuditContext(
        { source: `schedule:${job.data.type}` },
        async () => {
          if (isConversionScheduleJob(job.data)) {
            await dispatchConversionSchedule(job.data.type)
            return
          }
          switch (job.data.type) {
            case ScheduleJobData.enqueueBroadcast:
              await enqueueBroadcast()
              return

            case ScheduleJobData.enqueueRecurringBroadcasts:
              await enqueueRecurringBroadcasts()
              return

            case ScheduleJobData.materializeRecurringBroadcasts:
              await materializeRecurringBroadcasts(job.data.data.items)
              return

            case ScheduleJobData.prepareBroadcast:
              await prepareBroadcast(job.data.data.broadcastId)
              return

            case ScheduleJobData.purgeDraftBroadcastRecipients:
              await purgeDraftBroadcastRecipients({
                job,
                token,
                workspaceId: job.data.data.workspaceId,
                broadcastId: job.data.data.broadcastId,
              })
              return

            case ScheduleJobData.sendBroadcast:
              await processBroadcastContacts(job.data.data.broadcastId)
              return

            case ScheduleJobData.finalizeBroadcasts:
              await finalizeBroadcasts()
              return

            case ScheduleJobData.reconcileBroadcasts:
              await reconcileBroadcasts()
              return

            case ScheduleJobData.enqueueMarketingMessages:
              await enqueueMarketingMessages()
              return

            case ScheduleJobData.dispatchMarketingMessages:
              await dispatchMarketingMessages()
              return

            case ScheduleJobData.finalizeMarketingMessages:
              await finalizeMarketingMessages()
              return

            case ScheduleJobData.evaluateTriggers:
              await scanDateTimeTriggers()
              return

            case ScheduleJobData.cleanupTriggers:
              await cleanupTriggerExecutions()
              return

            case ScheduleJobData.evaluateDateTimeWebhooks:
              await scanDateTimeWebhooks()
              return

            case ScheduleJobData.cleanupWebhookExecutions:
              await cleanupWebhookExecutions()
              return

            case ScheduleJobData.scanSmartDelay:
              await scanSmartDelay()
              return

            case ScheduleJobData.scanAppointmentReminders:
              await scanAppointmentReminders(job.data.data)
              return

            case ScheduleJobData.repairPendingAdClicks:
              await repairPendingAdClicks()
              return

            case ScheduleJobData.scanAbandonedCarts:
              await scanAbandonedCarts()
              return

            case ScheduleJobData.expireUnpaidOrders:
              await expireUnpaidOrders()
              return

            case ScheduleJobData.syncUserQuota:
              await syncUserQuota()
              return

            case ScheduleJobData.syncDeploymentQuota:
              await syncDeploymentQuota()
              return

            case ScheduleJobData.reconcileTenants:
              await reconcileTenants()
              return

            case ScheduleJobData.maintainMacPartitions:
              await maintainMacPartitions()
              return

            case ScheduleJobData.maintainChannelPostMetricPartitions:
              await maintainChannelPostMetricPartitions()
              return

            case ScheduleJobData.maintainLeaderboardPartitions:
              await maintainLeaderboardPartitions()
              return

            case ScheduleJobData.finishOverdueLeaderboards:
              await finishOverdueLeaderboards()
              return

            case ScheduleJobData.maintainLeaderboardRankings:
              await maintainLeaderboardRankings()
              return

            case ScheduleJobData.scanCoexistRuns:
              await scanCoexistRuns()
              return

            case ScheduleJobData.scanContactScans:
              await scanContactScans()
              return

            case ScheduleJobData.scanChannelPostSyncs:
              await scanChannelPostSyncs()
              return

            case ScheduleJobData.enqueueSocialPostTargets:
              await enqueueSocialPostTargets()
              return

            case ScheduleJobData.materializeSocialPostRecurrences:
              await materializeSocialPostRecurrences()
              return

            case ScheduleJobData.scanSocialPostFeeds:
              await scanSocialPostFeeds()
              return

            case ScheduleJobData.recoverSocialPostTargets:
              await recoverSocialPostTargets()
              return

            // Not workspace-scoped: one sweep over every workspace's jobs.
            case ScheduleJobData.reconcileStaleAiMediaJobs:
              await reconcileStaleAiMediaJobs()
              return
            case ScheduleJobData.requeueStuckMediaNormalize:
              await requeueStuckMediaNormalize()
              return

            case ScheduleJobData.scanAiSeriesRuns:
              await scanAiSeriesRuns()
              return

            case ScheduleJobData.expireAiSeriesApprovals:
              await expireAiSeriesApprovals()
              return

            case ScheduleJobData.refreshSocialAccountTokens:
              await refreshSocialAccountTokens()
              return

            case ScheduleJobData.sweepConnectLinks:
              await sweepConnectLinksJob()
              return

            case ScheduleJobData.pollSmtpInboxes:
              await pollSmtpInboxes()
              return

            case ScheduleJobData.scanAiHandoverBulkRuns:
              await scanAiHandoverBulkRuns()
              return

            case ScheduleJobData.scanContactSyncRuns:
              await scanContactSyncRuns()
              return

            case ScheduleJobData.reconcileConversationIntelligence:
              return await reconcileConversationIntelligence()
            case ScheduleJobData.dispatchConversationIntelligence:
              return await dispatchConversationIntelligence()
            case ScheduleJobData.reconcileMetaCatalogSyncs:
              await reconcileMetaCatalogSyncs()
              return

            case ScheduleJobData.purgeCoexistStaging:
              await purgeCoexistStaging()
              return

            case ScheduleJobData.purgeWhatsappSignupSessions:
              await purgeWhatsappSignupSessions()
              return

            case ScheduleJobData.purgeExpiredConnectSessions:
              await purgeExpiredConnectSessions()
              return

            case ScheduleJobData.purgeWorkspaces:
              await purgeWorkspaces()
              return

            case ScheduleJobData.purgeDeletedUsers:
              await purgeDeletedUsers()
              return

            case ScheduleJobData.clearExpiredSupportAccess:
              await clearExpiredSupportAccess()
              return

            case ScheduleJobData.googleAdsHousekeeping:
              await googleAdsHousekeeping()
              return

            case ScheduleJobData.metaCapiHousekeeping:
              await conversionsMaintenance()
              return

            case ScheduleJobData.googleAdsSyncSetups:
              await googleAdsSyncSetups()
              return

            case ScheduleJobData.dispatchProfileSnapshots:
              await dispatchProfileSnapshots()
              return

            case ScheduleJobData.purgeExpiredOAuthTokens:
              await purgeExpiredOAuthTokens()
              return

            case ScheduleJobData.purgeBroadcasts:
              await purgeBroadcasts()
              return

            case ScheduleJobData.purgeAutomationThrottle:
              await purgeAutomationThrottle()
              return

            // Not workspace-scoped, so no `isBlockedJob` guard (invariant 15
            // excludes schedule crons other than the two broadcast handlers).
            case ScheduleJobData.purgeErrorLogs:
              await purgeErrorLogs()
              return

            // Global retention (all tenants), not workspace-scoped: no
            // `withBlockedOwnerGuard` / `isBlockedJob`.
            case ScheduleJobData.recoverPlatformAiCharges:
              await runPlatformAiChargeSweep("recover")
              return

            case ScheduleJobData.purgePlatformAiCharges:
              await runPlatformAiChargeSweep("purge")
              return

            case ScheduleJobData.purgePlatformAiUsage:
              await purgePlatformAiUsage()
              return

            // Not workspace-scoped (the jobs they enqueue are guarded in the
            // default worker), so no `isBlockedJob` guard here either.
            case ScheduleJobData.redispatchInboundWebhookRequests:
              await redispatchInboundWebhookRequests()
              return

            case ScheduleJobData.sweepWebhookDeliveries:
              await sweepWebhookDeliveries()
              return

            case ScheduleJobData.redispatchTemplateJobs:
              await redispatchTemplateJobs()
              return

            case ScheduleJobData.purgeInboundWebhookRequests:
              await purgeInboundWebhookRequests()
              return

            case ScheduleJobData.purgeCommentAutomationEvents:
              await purgeCommentAutomationEvents()
              return

            case ScheduleJobData.purgeExpiredCallRecordings:
              await purgeExpiredCallRecordings()
              return

            // Not workspace-scoped: one sweep over every workspace's exports.
            case ScheduleJobData.purgeExpiredContactExports:
              await purgeExpiredContactExports()
              return

            case ScheduleJobData.sweepStaleWhatsappCalls:
              await sweepStaleWhatsappCalls()
              return

            // Not workspace-scoped: sweeps every workspace's temporary files;
            // each row's destination call runs behind its own blocked-owner guard.
            case ScheduleJobData.recoverTemporaryFiles:
              await recoverTemporaryFiles()
              return

            case ScheduleJobData.purgeTemporaryFiles:
              await purgeTemporaryFiles()
              return

            // Meta Business Agent test-only mode: re-queues the job of a stale
            // "no reply seen" watch.
            case ScheduleJobData.recoverStaleReplyWatches:
              await recoverStaleReplyWatches()
              return

            // Clears the old `autoTaken` reply-watch outcomes.
            case ScheduleJobData.clearExpiredReplyWatchOutcomes:
              await clearExpiredReplyWatchOutcomes()
              return

            case ScheduleJobData.refreshChannelTokens:
              await refreshChannelTokens(job.data.data.channels)
              return

            case ScheduleJobData.refreshLicense:
              await refreshLicense()
              return

            case ScheduleJobData.unsubscribeExpiredTrials:
              await unsubscribeExpiredTrials(job.data.data.cursor)
              return

            case ScheduleJobData.teardownExpiredTrial:
              await teardownExpiredTrial(job.data.data.userId)
              return

            default: {
              const unhandled: never = job.data
              logger.warn({ unhandled }, "Unknown schedule job type")
            }
          }
        },
      ),
    { name: adsLeadConsumerName() },
  )
}

runWorker("schedule", startScheduleWorker)
