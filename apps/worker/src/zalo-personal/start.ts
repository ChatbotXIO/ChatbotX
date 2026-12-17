import {
  buildIntegrationEphemeralStore,
  coexistService,
  integrationZaloPersonalService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import {
  isZaloPersonalSessionError,
  UPLOAD_DONE_TTL_SECONDS,
  uploadDoneKey,
  type ZaloPersonalAuthValue,
} from "@chatbotx.io/integration-zalo-personal"
import { findWorkingZaloAccountProxy } from "@chatbotx.io/integration-zalo-personal/proxy-check"
import { startZaloListener } from "@chatbotx.io/integration-zalo-personal/runtime"
import { distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { channelTypes } from "@chatbotx.io/utils/channel"
import {
  enqueueIntegrationJob,
  IntegrationJobAction,
} from "@chatbotx.io/worker-config"
import { normalizeError } from "universal-error-normalizer"
import { env } from "../env"
import { logger } from "../lib/logger"
import { runJobWithAuditContext } from "../lib/run-job-with-audit-context"
import { onShutdown } from "../lib/shutdown"
import { runZaloPersonalHistorySync } from "./history-sync"
import { ZaloPersonalListenerSupervisor } from "./listener-supervisor"
import { abortActiveZaloQrLogins } from "./qr-login"

const SWEEP_INTERVAL_MS = 20_000

/**
 * Deterministic and colon-free: a message delivered twice (a socket that
 * reconnects mid-delivery) is queued once.
 */
const messageJobId = (zaloUserId: string, msgId: string): string =>
  `zalop-${zaloUserId}-${msgId}`.replaceAll(":", "-")

type ProxyTarget = {
  id: string
  workspaceId: string
  auth: Record<string, unknown>
}

/**
 * Finds a working proxy of the account's list and, when it is not the one in
 * use, moves the account to it. `null` (nothing to do) when the account has
 * no proxy or its list was changed while it was tested: the listener picks
 * the new list up on its own.
 */
const failoverZaloProxy = async (target: ProxyTarget) => {
  const auth = target.auth as ZaloPersonalAuthValue
  const found = await findWorkingZaloAccountProxy(auth)
  if (!found) {
    return null
  }
  if (found.status === "switched" && auth.proxy) {
    const switched = await integrationZaloPersonalService.switchActiveProxy({
      id: target.id,
      workspaceId: target.workspaceId,
      proxy: auth.proxy,
      index: found.index,
    })
    return switched ? "switched" : null
  }
  return found.status
}

/**
 * Scheduled retry of an account stopped because all its proxies were dead:
 * on a working proxy, resumes it, only if it still waits for this retry
 * (same list, still `proxy_unreachable`, connection not paused/removed).
 */
const resumeAfterProxyRetry = async (target: ProxyTarget) => {
  const auth = target.auth as ZaloPersonalAuthValue
  const found = await findWorkingZaloAccountProxy(auth)
  if (!(found && auth.proxy) || found.status === "allDead") {
    return false
  }
  return await integrationZaloPersonalService.resumeAfterProxyRetry({
    id: target.id,
    workspaceId: target.workspaceId,
    proxy: auth.proxy,
    index: found.index,
  })
}

const toLogData = (data: Record<string, unknown>) => {
  const { err, ...rest } = data
  return err === undefined ? rest : { ...rest, err: normalizeError(err) }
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
    failoverProxy: (target) => failoverZaloProxy(target),
    proxyRetry: {
      listTargets: () =>
        integrationZaloPersonalService.listProxyRetryTargets({
          limit: 10_000,
        }),
      claim: (key, owner, ttl) => distributedStore.claimKey(key, owner, ttl),
      resume: async (target) => {
        const resumed = await withBlockedOwnerGuard(target.workspaceId, () =>
          resumeAfterProxyRetry(target),
        )
        return resumed === true
      },
    },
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
 * Starts Zalo personal inside the `low` worker process (`low/worker.ts`): the
 * listener supervisor (the live Zalo sockets, old message sync) and the
 * shutdown hook of the QR logins, which run as `low` jobs
 * (`LowJobAction.zaloPersonalQrLogin`). There is no Zalo personal queue or
 * process of its own; call this once per process.
 */
export function startZaloPersonal() {
  // Closers run together: this one ends the logins so the `low` queue's own
  // drain does not wait minutes for a person who will never scan.
  onShutdown("zalo-personal-qr-logins", abortActiveZaloQrLogins)
  startListenerSupervisor()
}
