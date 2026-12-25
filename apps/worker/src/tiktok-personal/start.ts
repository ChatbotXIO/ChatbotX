import {
  coexistService,
  integrationTiktokPersonalService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import {
  isTiktokPersonalSessionError,
  type TiktokPersonalAuthValue,
} from "@chatbotx.io/integration-tiktok-personal"
import { findWorkingTiktokAccountProxy } from "@chatbotx.io/integration-tiktok-personal/proxy-check"
import {
  getTiktokApi,
  startTiktokListener,
} from "@chatbotx.io/integration-tiktok-personal/runtime"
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
import { runTiktokPersonalHistorySync } from "./history-sync"
import { TiktokPersonalListenerSupervisor } from "./listener-supervisor"
import { abortActiveTiktokQrLogins } from "./qr-login"

const SWEEP_INTERVAL_MS = 20_000
/** Own timer: a slow account read in a sweep must not stall lease renewal. */
const LEASE_RENEW_INTERVAL_MS = 15_000

/**
 * Deterministic and colon-free: a message delivered twice (a socket that
 * reconnects mid-delivery, one push per device) is queued once.
 */
const messageJobId = (tiktokUserId: string, serverMessageId: string): string =>
  `tiktokp-${tiktokUserId}-${serverMessageId}`.replaceAll(":", "-")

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
const failoverTiktokProxy = async (target: ProxyTarget) => {
  const auth = target.auth as TiktokPersonalAuthValue
  const found = await findWorkingTiktokAccountProxy(auth)
  if (!found) {
    return null
  }
  logger.info(
    {
      integrationId: target.id,
      workspaceId: target.workspaceId,
      status: found.status,
      proxyAttempts: found.attempts,
    },
    "TikTok personal account's proxies tested after listener failures",
  )
  if (found.status === "switched" && auth.proxy) {
    const switched = await integrationTiktokPersonalService.switchActiveProxy({
      id: target.id,
      workspaceId: target.workspaceId,
      proxy: auth.proxy,
      index: found.index,
    })
    return switched ? "switched" : null
  }
  return found.status
}

const toLogData = (data: Record<string, unknown>) => {
  const { err, ...rest } = data
  return err === undefined ? rest : { ...rest, err: normalizeError(err) }
}

const startListenerSupervisor = () => {
  if (
    !env.TIKTOK_PERSONAL_LISTENER_ENABLED ||
    env.TIKTOK_PERSONAL_MAX_LISTENERS === 0
  ) {
    logger.info("TikTok personal listener disabled in this process")
    return
  }
  const supervisor = new TiktokPersonalListenerSupervisor({
    owner: `tiktok-listener-${createId()}`,
    capacity: env.TIKTOK_PERSONAL_MAX_LISTENERS,
    // Every active account: a replica must see the ones others hold to skip
    // them and the ones nobody holds to claim them.
    listTargets: () =>
      integrationTiktokPersonalService.listListenTargets({ limit: 50_000 }),
    lease: {
      claim: (key, owner, ttl) => distributedStore.claimKey(key, owner, ttl),
      renew: (key, owner, ttl) =>
        distributedStore.renewKeyIfOwner(key, owner, ttl),
      release: (key, owner) => distributedStore.releaseKeyIfOwner(key, owner),
    },
    startListener: (auth, handlers) =>
      startTiktokListener(
        auth as Parameters<typeof startTiktokListener>[0],
        handlers,
      ),
    isSessionError: isTiktokPersonalSessionError,
    enqueueMessage: async (target, payload) => {
      const data = {
        integrationType: "tiktokPersonal",
        integrationIdentifier: target.tiktokUserId,
        payload,
      }
      await enqueueIntegrationJob(
        // The owner's own messages are echoes: bookkeeping on the low queue,
        // never ahead of a customer's message.
        payload.fromSelf
          ? { type: IntegrationJobAction.incomingMessageEcho, data }
          : { type: IntegrationJobAction.incomingMessage, data },
        {
          jobId: messageJobId(target.tiktokUserId, payload.serverMessageId),
        },
      )
    },
    markListening: (target) =>
      integrationTiktokPersonalService.markListening({
        id: target.id,
        workspaceId: target.workspaceId,
      }),
    markStopped: (target, error) =>
      integrationTiktokPersonalService.markListenerStopped({
        id: target.id,
        workspaceId: target.workspaceId,
        error,
      }),
    failoverProxy: (target) => failoverTiktokProxy(target),
    markProxyUnreachable: (target) =>
      integrationTiktokPersonalService.markProxyUnreachable({
        id: target.id,
        workspaceId: target.workspaceId,
      }),
    history: {
      listRuns: (integrationIds) =>
        coexistService.findClaimableRunsForIntegrations({
          channel: channelTypes.enum.tiktokPersonal,
          integrationIds,
        }),
      sync: async ({ runId, target, isHeld }) => {
        await withBlockedOwnerGuard(target.workspaceId, () =>
          runJobWithAuditContext(
            {
              workspaceId: target.workspaceId,
              source: "tiktokPersonal:historySync",
            },
            () =>
              runTiktokPersonalHistorySync({
                runId,
                target,
                source: { api: getTiktokApi },
                isHeld,
              }),
          ),
        )
      },
    },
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
        "TikTok personal listener sweep failed",
      )
    })
  }
  const renew = () => {
    supervisor.renewLeases().catch((error: unknown) => {
      logger.error(
        { err: normalizeError(error) },
        "TikTok personal lease renewal failed",
      )
    })
  }
  const timer = setInterval(tick, SWEEP_INTERVAL_MS)
  const renewTimer = setInterval(renew, LEASE_RENEW_INTERVAL_MS)
  tick()
  onShutdown("tiktok-personal-listeners", async () => {
    clearInterval(timer)
    clearInterval(renewTimer)
    await supervisor.stop()
  })
}

/**
 * Starts TikTok personal inside the `low` worker process (`low/worker.ts`):
 * the listener supervisor (the live TikTok sockets) and the shutdown hook of
 * the QR logins, which run as `low` jobs (`LowJobAction.tiktokPersonalQrLogin`).
 * Call this once per process.
 */
export function startTiktokPersonal() {
  // Closers run together: this one ends the logins (and their Chrome) so the
  // `low` queue's own drain does not wait minutes for a scan.
  onShutdown("tiktok-personal-qr-logins", abortActiveTiktokQrLogins)
  startListenerSupervisor()
}
