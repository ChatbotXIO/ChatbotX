import {
  ChannelPostExportJobAction,
  type ChannelPostExportJobData,
  DefaultJobAction,
  type DefaultJobData,
  queueNames,
  TemplateJobAction,
  type TemplateJobData,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { env } from "../env"
import { createQueueWorker } from "../lib/create-queue-worker"
import { isBlockedWorkspace } from "../lib/is-blocked-workspace"
import { logger } from "../lib/logger"
import { resolveWorkspaceId } from "../lib/resolve-workspace-id"
import { runJobWithAuditContext } from "../lib/run-job-with-audit-context"
import { runWorker } from "../lib/shutdown"
import { handleBulkTagContacts } from "./handlers/bulk-tag-contacts"
import {
  exportChannelPostComments,
  failBlockedChannelPostExport,
} from "./handlers/export-channel-post-comments"
import { loopableExportContacts } from "./handlers/export-contacts"
import { exportCoupons } from "./handlers/export-coupons"
import { exportLeaderboardParticipants } from "./handlers/export-leaderboard-participants"
import { cleanupExternalAgentConnector } from "./handlers/external-agent-connector-cleanup"
import { fanOutTemplateUpdate } from "./handlers/fan-out-template-update"
import {
  failBlockedTemplateInstall,
  installTemplate,
} from "./handlers/install-template"
import {
  clearMetaInferredOwnerLabels,
  refreshMetaRoutingRoles,
} from "./handlers/meta-business-agent-routing"
import { checkMetaCatalogSync } from "./handlers/meta-catalog/check"
import { importMetaCatalogProducts } from "./handlers/meta-catalog/import-products"
import { submitMetaCatalogSync } from "./handlers/meta-catalog/submit"
import {
  processPipelineStageBulk,
  releasePipelineStageBulkClaim,
} from "./handlers/pipeline-stage-bulk"
import {
  processInboundWebhookRequest,
  skipBlockedInboundWebhookRequest,
} from "./handlers/process-inbound-webhook-request"
import { retryRealtimeMemberRevoke } from "./handlers/retry-realtime-member-revoke"
import { runImport } from "./handlers/run-import"
import { sendAppointmentReminder } from "./handlers/send-appointment-reminder"
import { sendAuditLog } from "./handlers/send-audit-log"
import { handleSyncChannelLabels } from "./handlers/sync-channel-labels"
import { syncExternalCalendarEvent } from "./handlers/sync-external-calendar-event"
import { handleSyncTag } from "./handlers/sync-tag"
import {
  skipBlockedTemplateSync,
  syncTemplateInstallation,
} from "./handlers/sync-template-installation"
import {
  skipBlockedTemplateUninstall,
  uninstallTemplate,
} from "./handlers/uninstall-template"
import {
  deleteWelcomeMessageFlows,
  syncWelcomeMessageFlows,
} from "./handlers/welcome-message-flows"

async function runGuardedJob<T>(
  data: unknown,
  auditParams: {
    source: string
    requestedUserId?: string
    ipAddress?: string
    userAgent?: string
  },
  handler: () => Promise<T>,
  // For jobs backed by a durable row that must leave its pending set when the
  // owner is blocked, or a re-dispatch scan keeps re-finding it.
  onBlocked?: () => Promise<void>,
): Promise<T | undefined> {
  const workspaceId = await resolveWorkspaceId(data)
  if (await isBlockedWorkspace(workspaceId)) {
    await onBlocked?.()
    return
  }
  return runJobWithAuditContext({ workspaceId, ...auditParams }, handler)
}

function startDefaultWorker() {
  createQueueWorker(
    queueNames.enum.default,
    async (job: Job<DefaultJobData>) => {
      logger.debug(
        { jobId: job.id, type: job.data.type },
        "Worker received job",
      )

      switch (job.data.type) {
        case DefaultJobAction.sendAuditLog:
          await sendAuditLog(job.data.data)
          return
        case DefaultJobAction.exportContacts: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            loopableExportContacts(data),
          )
          return
        }
        case DefaultJobAction.exportCoupons: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            exportCoupons(data),
          )
          return
        }
        case DefaultJobAction.exportLeaderboardParticipants: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            exportLeaderboardParticipants(data),
          )
          return
        }
        case DefaultJobAction.bulkTagContacts: {
          const { type, data } = job.data
          await runGuardedJob(
            data,
            {
              source: `default:${type}`,
              requestedUserId: data.requestedUserId,
            },
            () =>
              handleBulkTagContacts(data, { attemptsMade: job.attemptsMade }),
          )
          return
        }
        case DefaultJobAction.runImport: {
          const { type, data } = job.data
          await runGuardedJob(
            data,
            {
              source: `default:${type}`,
              ipAddress: data.ipAddress,
              userAgent: data.userAgent,
            },
            () => runImport(data),
          )
          return
        }
        case DefaultJobAction.syncTag: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            handleSyncTag(data),
          )
          return
        }
        case DefaultJobAction.syncChannelLabels: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            handleSyncChannelLabels(data),
          )
          return
        }
        case DefaultJobAction.submitMetaCatalogSync: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            submitMetaCatalogSync(data),
          )
          return
        }
        case DefaultJobAction.importMetaCatalogProducts: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            importMetaCatalogProducts(data),
          )
          return
        }
        case DefaultJobAction.checkMetaCatalogSync: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            checkMetaCatalogSync(data),
          )
          return
        }
        case DefaultJobAction.syncExternalCalendarEvent: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            syncExternalCalendarEvent(data, job),
          )
          return
        }
        case DefaultJobAction.sendAppointmentReminder: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            sendAppointmentReminder(data),
          )
          return
        }
        case DefaultJobAction.processInboundWebhookRequest: {
          const { type, data } = job.data
          await runGuardedJob(
            data,
            { source: `default:${type}` },
            () => processInboundWebhookRequest(data, job),
            () => skipBlockedInboundWebhookRequest(data),
          )
          return
        }
        case DefaultJobAction.syncWelcomeMessageFlows: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            syncWelcomeMessageFlows(data),
          )
          return
        }
        case DefaultJobAction.deleteWelcomeMessageFlows: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            deleteWelcomeMessageFlows(data),
          )
          return
        }
        case DefaultJobAction.processPipelineStageBulk: {
          const { type, data } = job.data
          await runGuardedJob(
            data,
            {
              source: `default:${type}`,
              requestedUserId: data.actorUserId ?? undefined,
            },
            () => processPipelineStageBulk(data),
            // A blocked owner skips the job; the stage must not stay claimed
            // (hidden from writers) forever.
            () => releasePipelineStageBulkClaim(data),
          )
          return
        }
        case DefaultJobAction.retryRealtimeMemberRevoke: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, async () => {
            try {
              await retryRealtimeMemberRevoke(data)
            } catch (err) {
              if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
                logger.error(
                  { err, userId: data.userId, workspaceId: data.workspaceId },
                  "Realtime member connection revoke retry exhausted",
                )
              }
              throw err
            }
          })
          return
        }
        case DefaultJobAction.externalAgentConnectorCleanup:
          await cleanupExternalAgentConnector(job.data.data)
          return
        case DefaultJobAction.metaRoutingRefresh: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            refreshMetaRoutingRoles(data),
          )
          return
        }
        case DefaultJobAction.metaClearInferredOwnerLabels: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `default:${type}` }, () =>
            clearMetaInferredOwnerLabels(data),
          )
          return
        }
        default:
          logger.warn(`Unknown job name: ${job.name}`)
          return
      }
    },
    {
      onFailed: (job, err) => {
        if (!job) {
          return
        }
        // Logged only. This used to write an `ErrorLog` row for every failed job,
        // but `ErrorLog` records third-party API failures and most default-queue
        // jobs (exportContacts, runImport, installTemplate, …) never call one. The
        // six jobs that do call a third party log explicitly in their own handlers,
        // where the provider is actually knowable — `syncTag` alone hits both
        // Messenger and Zalo, which no single catch-all label could attribute.
        logger.error({ err, jobId: job.id }, "Job has failed")
      },
    },
  )
}

/**
 * Template jobs run off their own queue with a small concurrency, hosted in
 * this process: a burst of syncs after a widely installed template is saved
 * queues up there instead of holding the `default` queue's slots.
 */
function startTemplateWorker() {
  createQueueWorker(
    queueNames.enum.template,
    async (job: Job<TemplateJobData>) => {
      switch (job.data.type) {
        case TemplateJobAction.installTemplate: {
          const { type, data } = job.data
          await runGuardedJob(
            data,
            { source: `template:${type}` },
            () => installTemplate(data, job),
            () => failBlockedTemplateInstall(data),
          )
          return
        }
        case TemplateJobAction.uninstallTemplate: {
          const { type, data } = job.data
          await runGuardedJob(
            data,
            { source: `template:${type}` },
            () => uninstallTemplate(data, job),
            () => skipBlockedTemplateUninstall(data),
          )
          return
        }
        case TemplateJobAction.syncTemplateInstallation: {
          const { type, data } = job.data
          await runGuardedJob(
            data,
            { source: `template:${type}` },
            () => syncTemplateInstallation(data, job),
            () => skipBlockedTemplateSync(data),
          )
          return
        }
        case TemplateJobAction.fanOutTemplateUpdate: {
          const { type, data } = job.data
          await runGuardedJob(data, { source: `template:${type}` }, () =>
            fanOutTemplateUpdate(data),
          )
          return
        }
        default:
          logger.warn({ jobId: job.id }, "Unknown template job")
          return
      }
    },
    { concurrency: env.TEMPLATE_WORKER_CONCURRENCY },
  )
}

/**
 * Channel comment exports run off their own queue with a small concurrency,
 * hosted in this process: each can wait minutes on a channel's usage hints, and
 * on the `default` queue a few of them would hold every slot. A worker that
 * predates this queue never consumes it, so during a rolling deploy a new job
 * waits for a new worker instead of being completed as a no-op by an old one.
 */
function startChannelPostExportWorker() {
  createQueueWorker(
    queueNames.enum.channelPostExport,
    async (job: Job<ChannelPostExportJobData>) => {
      switch (job.data.type) {
        // One handler for both: the second carries the options and header row.
        case ChannelPostExportJobAction.exportChannelPostComments:
        case ChannelPostExportJobAction.exportChannelPostCommentsWithOptions: {
          const { type, data } = job.data
          await runGuardedJob(
            data,
            {
              source: `channelPostExport:${type}`,
              requestedUserId: data.requestedUserId,
            },
            () => exportChannelPostComments(data),
            async () => {
              logger.warn(
                {
                  fileId: data.fileId,
                  reason: "failed",
                  stage: "blockedOwner",
                  workspaceId: data.workspaceId,
                },
                "channelPostExport: the owner is blocked, failing the export",
              )
              await failBlockedChannelPostExport(data)
            },
          )
          return
        }
        default:
          logger.warn({ jobId: job.id }, "Unknown channel post export job")
          return
      }
    },
    { concurrency: env.CHANNEL_POST_EXPORT_WORKER_CONCURRENCY },
  )
}

const startDefaultAndHostedWorkers = () => {
  startDefaultWorker()
  startTemplateWorker()
  startChannelPostExportWorker()
}

runWorker("default", startDefaultAndHostedWorkers)
