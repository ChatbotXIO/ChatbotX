import {
  commentAutomationService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import {
  type AdsAttributionJobData,
  type AdsCreateJobData,
  type AdsSyncJobData,
  type ContactInfoCaptureJobData,
  type LeaderboardJobData,
  LowJobAction,
  type LowJobData,
  type PostPublishJobData,
  type ProfileSnapshotJobData,
  queueNames,
  type TemporaryFileDeliveryJobData,
  type WebhookDeliveryJobData,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { processAdsAttributionJob } from "../ads-attribution/process-job"
import { processAdsCreateJob } from "../ads-create/process-job"
import { processAdsSyncJob } from "../ads-sync/process-job"
import { backfillFirstCustomerMessageAt } from "../backfill/first-customer-message-at"
import { handleLowJobFailed } from "../channel-post-sync/low-job-failed"
import { recordLiveVideoStatusChange } from "../channel-post-sync/record-live-video"
import { refreshChannelPost } from "../channel-post-sync/refresh-channel-post"
import { refreshChannelPostMetrics } from "../channel-post-sync/refresh-channel-post-metrics"
import { refreshPostAuthorAvatar } from "../channel-post-sync/refresh-post-author-avatar"
import { syncChannelPosts } from "../channel-post-sync/sync-channel-posts"
import { env } from "../env"
import { captureContactProfileSnapshot } from "../integration/handlers/capture-contact-profile-snapshot"
import { runAdConversationResync } from "../integration/handlers/coexist/ad-conversation-resync"
import { coexistAttachmentDownload } from "../integration/handlers/coexist/attachment-download"
import { updateContactAvatar } from "../integration/handlers/contact/update-avatar"
import { processContactInfoCapture } from "../integration/handlers/contact-info-capture"
import { contactMarkAsRead } from "../integration/handlers/conversation"
import { processIncomingMessage } from "../integration/handlers/incoming-message"
import { handleMessageStatus } from "../integration/handlers/message-status"
import { receiveComment } from "../integration/handlers/received-message"
import { runIntegrationJobWithWebhookContext } from "../integration/job-context"
import { processLeaderboardJob } from "../leaderboard/process-job"
import { createQueueWorker } from "../lib/create-queue-worker"
import { deferOnLockContention } from "../lib/lock-contention-deferral"
import { logger } from "../lib/logger"
import { resolveWorkspaceId } from "../lib/resolve-workspace-id"
import { runJobWithAuditContext } from "../lib/run-job-with-audit-context"
import { runWorker } from "../lib/shutdown"
import { processPostPublishJob } from "../post-publish/process-job"
import { recheckPublishDestinationScopes } from "../publish-destination/recheck-scopes"
import { processReconnectPublishFanOut } from "../publish-destination/reconnect-fan-out"
import { refreshPublishDestinationAvatar } from "../publish-destination/refresh-avatar"
import { logDeliveryJobFailed } from "../temporary-file/errors"
import { processTemporaryFileDeliveryJob } from "../temporary-file/process-job"
import { runTiktokPersonalQrLoginJob } from "../tiktok-personal/qr-login"
import { startTiktokPersonal } from "../tiktok-personal/start"
import { processWebhookDeliveryJob } from "../webhook-delivery/process-job"
import { runZaloPersonalQrLoginJob } from "../zalo-personal/qr-login"
import { startZaloPersonal } from "../zalo-personal/start"
import "../post-publish/register-feed-fetcher"

/**
 * The workspace a `low` job belongs to. Jobs routed here from the integration
 * ingress carry only the integration identifiers, so they resolve through the
 * integration, as the integration worker does; `undefined` (unresolvable) makes
 * the guard fail open, like every other job that cannot be attributed.
 */
async function resolveLowJobWorkspaceId(
  jobData: LowJobData,
): Promise<string | undefined> {
  // The backfill covers every workspace, so it has no guard workspace (see its
  // job JSDoc in worker-config).
  if (jobData.type === LowJobAction.backfillFirstCustomerMessageAt) {
    return
  }
  const { data } = jobData
  return "workspaceId" in data
    ? data.workspaceId
    : await resolveWorkspaceId(data)
}

/**
 * Runs one `low` job behind the blocked-owner guard, dispatching on its type.
 * `token` is the worker lock token an echo needs to be parked in the delayed
 * set when it loses a distributed-lock race.
 */
async function processLowJob(
  job: Job<LowJobData>,
  token: string | undefined,
): Promise<void> {
  const workspaceId = await resolveLowJobWorkspaceId(job.data)
  await withBlockedOwnerGuard(workspaceId, async () => {
    await runJobWithAuditContext(
      { workspaceId, source: `low:${job.data.type}` },
      async () => {
        const jobData = job.data
        switch (jobData.type) {
          case LowJobAction.coexistAttachmentDownload: {
            await coexistAttachmentDownload(job, jobData.data)
            return
          }
          case LowJobAction.updateContactAvatar: {
            await updateContactAvatar(jobData.data)
            return
          }
          case LowJobAction.reconnectPublishFanOut: {
            await processReconnectPublishFanOut(jobData.data)
            return
          }
          case LowJobAction.recheckPublishDestinationScopes: {
            await recheckPublishDestinationScopes(jobData.data)
            return
          }
          case LowJobAction.refreshPublishDestinationAvatar: {
            await refreshPublishDestinationAvatar(jobData.data)
            return
          }
          case LowJobAction.refreshPostAuthorAvatar: {
            await refreshPostAuthorAvatar(jobData.data)
            return
          }
          case LowJobAction.refreshChannelPost: {
            await refreshChannelPost(jobData.data)
            return
          }
          case LowJobAction.refreshChannelPostMetrics: {
            await refreshChannelPostMetrics(jobData.data)
            return
          }
          case LowJobAction.syncChannelPosts: {
            await syncChannelPosts(jobData.data)
            return
          }
          case LowJobAction.resyncConversationMessages: {
            await runAdConversationResync(jobData.data)
            return
          }
          case LowJobAction.replayMissedComment: {
            await receiveComment(jobData.data)
            return
          }
          case LowJobAction.messageStatus: {
            await runIntegrationJobWithWebhookContext(jobData, () =>
              handleMessageStatus(jobData.data, job),
            )
            return
          }
          case LowJobAction.contactMarkAsRead: {
            await runIntegrationJobWithWebhookContext(jobData, () =>
              contactMarkAsRead(jobData.data),
            )
            return
          }
          case LowJobAction.incomingMessageEcho: {
            // Same lock-race policy as the integration queue: a lost race
            // defers the echo instead of burning one of its two attempts.
            await deferOnLockContention(job, token, () =>
              runIntegrationJobWithWebhookContext(jobData, () =>
                processIncomingMessage(jobData.data),
              ),
            )
            return
          }
          case LowJobAction.backfillFirstCustomerMessageAt: {
            await backfillFirstCustomerMessageAt(jobData.data)
            return
          }
          case LowJobAction.zaloPersonalQrLogin: {
            await runZaloPersonalQrLoginJob(job, token, jobData.data)
            return
          }
          case LowJobAction.tiktokPersonalQrLogin: {
            await runTiktokPersonalQrLoginJob(job, token, jobData.data)
            return
          }
          case LowJobAction.liveVideoStatusChange: {
            await runIntegrationJobWithWebhookContext(jobData, () =>
              recordLiveVideoStatusChange(jobData.data),
            )
            return
          }
          default: {
            // Exhaustiveness guard — a new LowJobData variant without a
            // case here becomes a compile error.
            const _exhaustive: never = jobData
            logger.warn({ data: _exhaustive }, "Unhandled low job type")
            return
          }
        }
      },
    )
  })
}

/**
 * A missed-comment replay counts down its run's "processing" status whatever
 * happened to it — replied, declined, skipped by the owner guard or failed —
 * so the status clears when the last one is done. Never throws: a failed
 * count-down must not hide the job's own error or fail a job that succeeded.
 */
async function settleMissedCommentReplay(job: Job<LowJobData>): Promise<void> {
  if (job.data.type !== LowJobAction.replayMissedComment) {
    return
  }
  const { automationId } = job.data.data.replay
  try {
    await commentAutomationService.finishMissedCommentReplay(automationId)
  } catch (err) {
    logger.error(
      { err, automationId, jobId: job.id },
      "Failed to count down a missed-comment replay",
    )
  }
}

/**
 * Consumer for the `low` workload-class queue: light, high-volume, low-priority
 * jobs deliberately kept off the latency-sensitive `integration` queue so a
 * historical-import burst never starves customer replies.
 *
 * The queue split only isolates host resources (CPU, network, provider rate
 * limits) when this runs as its OWN process: production launches it as a
 * dedicated `worker low` service on the `worker-batch` node pool, separate from
 * `worker integration` on the webhook nodes, at `LOW_WORKER_CONCURRENCY`. The
 * image's `worker all` default (dev/fallback) runs every worker in one
 * container and does NOT provide that host-level isolation.
 *
 * Handlers are shared with the integration worker during the two-phase cutover
 * (integration still handles any jobs already queued under the old actions);
 * once that queue is drained, the integration-side cases are removed.
 *
 * This process also hosts the dedicated, rate-limited `profileSnapshot` consumer
 * (contact relationship snapshots) — non-urgent provider enrichment that must
 * not occupy the integration process — the small, rate-limited
 * `contactInfoCapture` consumer, the composed-post `postPublish` consumer,
 * the `adsAttribution` consumer (conversation and phone facts),
 * Zalo personal (QR logins as `low` jobs, and the live Zalo sockets),
 * the `temporaryFileDelivery` consumer (knowledge files streamed to
 * Meta's agent), and the `webhookDelivery` consumer (outbound message
 * webhooks, on its own queue so a tenant's broadcast never delays receipts).
 */
/** Concurrent publish attempts of one worker process. */
const POST_PUBLISH_WORKER_CONCURRENCY = 3

function startLowWorker() {
  createQueueWorker(
    queueNames.enum.low,
    async (job: Job<LowJobData>, token) => {
      try {
        await processLowJob(job, token)
      } finally {
        await settleMissedCommentReplay(job)
      }
    },
    {
      concurrency: env.LOW_WORKER_CONCURRENCY,
      onFailed: handleLowJobFailed,
    },
  )

  // Rate-limited provider enrichment (contact relationship snapshots). Its own
  // queue + limiter so the provider rate limit never throttles the shared
  // `low` jobs above; it runs here, off the latency-sensitive integration
  // process.
  createQueueWorker(
    queueNames.enum.profileSnapshot,
    async (job: Job<ProfileSnapshotJobData>) => {
      const workspaceId = job.data.data.workspaceId
      await withBlockedOwnerGuard(workspaceId, async () => {
        await runJobWithAuditContext(
          { workspaceId, source: `profile-snapshot:${job.data.type}` },
          async () => {
            await captureContactProfileSnapshot(job.data.data)
          },
        )
      })
    },
    {
      concurrency: 1,
      limiter: { max: env.PROFILE_SNAPSHOT_JOBS_PER_SECOND, duration: 1000 },
    },
  )

  // Leaderboard scoring: its own queue so a livestream burst never delays the
  // shared `low` jobs, with bounded concurrency so it cannot flood Postgres.
  createQueueWorker(
    queueNames.enum.leaderboard,
    async (job: Job<LeaderboardJobData>) => {
      const workspaceId = job.data.data.workspaceId
      await withBlockedOwnerGuard(workspaceId, async () => {
        await runJobWithAuditContext(
          { workspaceId, source: `leaderboard:${job.data.type}` },
          async () => {
            await processLeaderboardJob(job.data)
          },
        )
      })
    },
    { concurrency: env.LEADERBOARD_WORKER_CONCURRENCY },
  )

  // Broadcast "left a phone/email" attribution: its own queue so a burst of
  // replies carrying a phone number never takes `low` slots, with small
  // concurrency and a rate limit because every run reads message history.
  createQueueWorker(
    queueNames.enum.contactInfoCapture,
    async (job: Job<ContactInfoCaptureJobData>) => {
      const workspaceId = job.data.data.workspaceId
      await withBlockedOwnerGuard(workspaceId, async () => {
        await runJobWithAuditContext(
          { workspaceId, source: `contact-info-capture:${job.data.type}` },
          async () => {
            await processContactInfoCapture(job.data.data)
          },
        )
      })
    },
    {
      concurrency: env.CONTACT_INFO_CAPTURE_CONCURRENCY,
      limiter: {
        max: env.CONTACT_INFO_CAPTURE_JOBS_PER_SECOND,
        duration: 1000,
      },
    },
  )

  // Composed posts: one job per destination. The attempt, its claim and its
  // retries live in the database, so BullMQ never retries a job.
  createQueueWorker(
    queueNames.enum.postPublish,
    async (job: Job<PostPublishJobData>) => {
      await processPostPublishJob(job.data)
    },
    { concurrency: POST_PUBLISH_WORKER_CONCURRENCY },
  )

  // Zalo personal: the live Zalo sockets and old message sync. QR logins are
  // `low` jobs (above). Light I/O that needs an event loop no heavy job blocks,
  // which this process gives; sized by ZALO_PERSONAL_* (docs/zalo-personal.md).
  startZaloPersonal()

  // TikTok personal: the live TikTok sockets. QR logins (headless Chrome) are
  // `low` jobs (above); sized by TIKTOK_PERSONAL_* (docs/tiktok-personal.md).
  startTiktokPersonal()

  // Knowledge files uploaded to Meta's agent: each streams up to 100 MB for up
  // to 10 minutes, so it has its own queue (it never takes a slot of the
  // `integration` queue), a small concurrency per process, and a limiter BullMQ
  // keeps in Redis, so the per-minute cap holds across every worker process.
  createQueueWorker(
    queueNames.enum.temporaryFileDelivery,
    async (job: Job<TemporaryFileDeliveryJobData>) => {
      await processTemporaryFileDeliveryJob(job)
    },
    {
      concurrency: env.TEMPORARY_FILE_DELIVERY_CONCURRENCY,
      limiter: {
        max: env.TEMPORARY_FILE_DELIVERY_MAX_PER_MINUTE,
        duration: 60 * 1000,
      },
      onFailed: logDeliveryJobFailed,
    },
  )

  // Ad attribution facts: its own queue so a burst of first messages never
  // takes `low` slots; rate limited because every run reads message history.
  createQueueWorker(
    queueNames.enum.adsAttribution,
    async (job: Job<AdsAttributionJobData>) => {
      const workspaceId = job.data.data.workspaceId
      await withBlockedOwnerGuard(workspaceId, async () => {
        await runJobWithAuditContext(
          { workspaceId, source: `ads-attribution:${job.data.type}` },
          async () => {
            await processAdsAttributionJob(job.data)
          },
        )
      })
    },
    {
      concurrency: env.ADS_ATTRIBUTION_CONCURRENCY,
      limiter: { max: env.ADS_ATTRIBUTION_JOBS_PER_SECOND, duration: 1000 },
    },
  )

  // Ad inventory sync (discovery and one pass per account): its own queue so a
  // slow provider never holds an `adsAttribution` or `low` slot; every request
  // is admitted by the cost model first, so concurrency is small on purpose.
  createQueueWorker(
    queueNames.enum.adsSync,
    async (job: Job<AdsSyncJobData>) => {
      const workspaceId = job.data.data.workspaceId
      await withBlockedOwnerGuard(workspaceId, async () => {
        await runJobWithAuditContext(
          { workspaceId, source: `ads-sync:${job.data.type}` },
          async () => {
            await processAdsSyncJob(job.data)
          },
        )
      })
    },
    { concurrency: env.ADS_SYNC_CONCURRENCY },
  )

  // Ad creates (Stage 5): one job per request and dispatch generation; the
  // job takes the request's lease itself, so a second job for the same request
  // does nothing.
  createQueueWorker(
    queueNames.enum.adsCreate,
    async (job: Job<AdsCreateJobData>) => {
      const workspaceId = job.data.data.workspaceId
      await withBlockedOwnerGuard(workspaceId, async () => {
        await runJobWithAuditContext(
          { workspaceId, source: `ads-create:${job.data.type}` },
          async () => {
            await processAdsCreateJob(job.data)
          },
        )
      })
    },
    { concurrency: env.ADS_CREATE_CONCURRENCY },
  )

  // Outbound message webhooks: its own queue and concurrency. A delivery to a
  // blocked workspace must still settle its row as skipped (`deliverWebhook`
  // does), which the blocked-owner guard's bare return would leave leased, so
  // there is no guard here. The per-webhook in-flight cap lives in the job.
  createQueueWorker(
    queueNames.enum.webhookDelivery,
    async (job: Job<WebhookDeliveryJobData>) => {
      await processWebhookDeliveryJob(job)
    },
    { concurrency: env.WEBHOOK_DELIVERY_CONCURRENCY },
  )
}

runWorker("low", startLowWorker)
