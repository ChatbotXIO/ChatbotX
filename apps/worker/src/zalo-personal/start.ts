import {
  buildIntegrationEphemeralStore,
  coexistService,
  integrationZaloPersonalService,
  withBlockedOwnerGuard,
  zaloPersonalQrSessionStore,
} from "@chatbotx.io/business"
import {
  isZaloPersonalSessionError,
  UPLOAD_DONE_TTL_SECONDS,
  uploadDoneKey,
} from "@chatbotx.io/integration-zalo-personal"
import { startZaloListener } from "@chatbotx.io/integration-zalo-personal/runtime"
import { distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { channelTypes } from "@chatbotx.io/utils/channel"
import {
  enqueueIntegrationJob,
  IntegrationJobAction,
  queueNames,
  type ZaloPersonalJobData,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { normalizeError } from "universal-error-normalizer"
import { env } from "../env"
import { createQueueWorker } from "../lib/create-queue-worker"
import { logger } from "../lib/logger"
import { runJobWithAuditContext } from "../lib/run-job-with-audit-context"
import { onShutdown } from "../lib/shutdown"
import { runZaloPersonalHistorySync } from "./history-sync"
import { ZaloPersonalListenerSupervisor } from "./listener-supervisor"
import { abortActiveZaloQrLogins, processZaloPersonalQrLogin } from "./qr-login"

const SWEEP_INTERVAL_MS = 20_000

/**
 * Deterministic and colon-free: a message delivered twice (a socket that
 * reconnects mid-delivery) is queued once.
 */
const messageJobId = (zaloUserId: string, msgId: string): string =>
  `zalop-${zaloUserId}-${msgId}`.replaceAll(":", "-")

const toLogData = (data: Record<string, unknown>) => {
  const { err, ...rest } = data
  return err === undefined ? rest : { ...rest, err: normalizeError(err) }
}

const startQrLoginWorker = () => {
  createQueueWorker<ZaloPersonalJobData>(
    queueNames.enum.zaloPersonal,
    async (job: Job<ZaloPersonalJobData>) => {
      if (job.data.type !== "qrLogin") {
        return
      }
      const { sessionId } = job.data.data
      const session = await zaloPersonalQrSessionStore.getById(sessionId)
      if (!session) {
        // Expired, or the builder writes to another Redis (REDIS_CACHE_URL).
        logger.warn({ sessionId }, "Zalo personal QR login session not found")
        return
      }
      await withBlockedOwnerGuard(session.workspaceId, async () => {
        await runJobWithAuditContext(
          { workspaceId: session.workspaceId, source: "zaloPersonal:qrLogin" },
          () => processZaloPersonalQrLogin(sessionId),
        )
      })
    },
    { concurrency: env.ZALO_PERSONAL_QR_CONCURRENCY },
  )
  // Closers run together: this one ends the logins so the queue's own drain
  // does not wait minutes for a person who will never scan.
  onShutdown("zalo-personal-qr-logins", abortActiveZaloQrLogins)
}

const startListenerSupervisor = () => {
  if (
    !env.ZALO_PERSONAL_LISTENER_ENABLED ||
    env.ZALO_PERSONAL_MAX_LISTENERS === 0
  ) {
    logger.info("Zalo personal listener disabled in this process")
    return
  }
  const supervisor = new ZaloPersonalListenerSupervisor({
    owner: `zalo-listener-${createId()}`,
    capacity: env.ZALO_PERSONAL_MAX_LISTENERS,
    // Every active account: a replica must see the ones others hold to skip
    // them and the ones nobody holds to claim them.
    listTargets: () =>
      integrationZaloPersonalService.listListenTargets({ limit: 50_000 }),
    lease: {
      claim: (key, owner, ttl) => distributedStore.claimKey(key, owner, ttl),
      renew: (key, owner, ttl) =>
        distributedStore.renewKeyIfOwner(key, owner, ttl),
      release: (key, owner) => distributedStore.releaseKeyIfOwner(key, owner),
      ownerOf: (key) => distributedStore.getKeyOwner(key),
    },
    startListener: (auth, handlers) =>
      startZaloListener(
        auth as Parameters<typeof startZaloListener>[0],
        handlers,
      ),
    isSessionError: isZaloPersonalSessionError,
    enqueueMessage: async (target, payload) => {
      const data = {
        integrationType: "zaloPersonal",
        integrationIdentifier: target.zaloUserId,
        payload,
      }
      await enqueueIntegrationJob(
        // The owner's own messages are echoes: bookkeeping on the low queue,
        // never ahead of a customer's message.
        payload.fromSelf
          ? { type: IntegrationJobAction.incomingMessageEcho, data }
          : { type: IntegrationJobAction.incomingMessage, data },
        { jobId: messageJobId(target.zaloUserId, payload.msgId) },
      )
    },
    // Same store as `ctx.ephemeral` of this account's send jobs (`buildContext`
    // keys it by channel and integration id).
    recordUploadDone: (target, upload) =>
      buildIntegrationEphemeralStore({
        channel: channelTypes.enum.zaloPersonal,
        integrationId: target.id,
      }).put(
        uploadDoneKey(upload.fileId),
        upload.fileUrl,
        UPLOAD_DONE_TTL_SECONDS,
      ),
    history: {
      listRuns: (integrationIds) =>
        coexistService.findClaimableRunsForIntegrations({
          channel: channelTypes.enum.zaloPersonal,
          integrationIds,
        }),
      sync: async ({ runId, target, handle, isHeld }) => {
        await withBlockedOwnerGuard(target.workspaceId, () =>
          runJobWithAuditContext(
            {
              workspaceId: target.workspaceId,
              source: "zaloPersonal:historySync",
            },
            () =>
              runZaloPersonalHistorySync({
                runId,
                target,
                source: handle,
                isHeld,
              }),
          ),
        )
      },
    },
    markListening: (target) =>
      integrationZaloPersonalService.markListening({
        id: target.id,
        workspaceId: target.workspaceId,
      }),
    markStopped: (target, error) =>
      integrationZaloPersonalService.markListenerStopped({
        id: target.id,
        workspaceId: target.workspaceId,
        error,
      }),
    log: {
      info: (data, message) => logger.info(toLogData(data), message),
      warn: (data, message) => logger.warn(toLogData(data), message),
      error: (data, message) => logger.error(toLogData(data), message),
    },
  })

  const tick = () => {
    supervisor.sweep().catch((error: unknown) => {
      logger.error(
        { err: normalizeError(error) },
        "Zalo personal listener sweep failed",
      )
    })
  }
  const timer = setInterval(tick, SWEEP_INTERVAL_MS)
  tick()
  onShutdown("zalo-personal-listeners", async () => {
    clearInterval(timer)
    await supervisor.stop()
  })
}

/**
 * Starts the `zaloPersonal` QR-login consumer and the listener supervisor.
 * Hosted by the `low` worker process (`low/worker.ts`): both are light,
 * mostly-idle I/O that never competes with latency-sensitive queues.
 * `zalo-personal/worker.ts` still runs them alone when a deployment wants a
 * dedicated process; never load both in one process.
 */
export function startZaloPersonalWorker() {
  startQrLoginWorker()
  startListenerSupervisor()
}
