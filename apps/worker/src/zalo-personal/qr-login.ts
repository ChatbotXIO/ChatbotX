import {
  integrationZaloPersonalService,
  TERMINAL_ZALO_PERSONAL_QR_STATUSES,
  userService,
  workspaceMemberService,
  type ZaloPersonalQrErrorCode,
  zaloPersonalQrSessionStore,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  buildZaloPersonalAuth,
  readZaloProxyUrl,
  type ZaloPersonalAuthValue,
} from "@chatbotx.io/integration-zalo-personal"
import {
  runZaloQrLogin,
  ZaloQrLoginError,
} from "@chatbotx.io/integration-zalo-personal/runtime"
import type { LowJobZaloPersonalQrLogin } from "@chatbotx.io/worker-config"
import { DelayedError, type Job } from "bullmq"
import { normalizeError } from "universal-error-normalizer"
import { env } from "../env"
import { logger } from "../lib/logger"

/** How often a running login checks whether the user cancelled it. */
const CANCEL_POLL_MS = 2000

/** Logins running in this process, aborted when the worker shuts down. */
const activeLogins = new Set<AbortController>()

export const abortActiveZaloQrLogins = (): void => {
  for (const controller of activeLogins) {
    controller.abort()
  }
}

const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set<ZaloPersonalQrErrorCode>(
  ["channelDuplicated", "channelLimitReached"],
)

const toErrorCode = (error: unknown): ZaloPersonalQrErrorCode =>
  error instanceof ChatbotXException && KNOWN_ERROR_CODES.has(error.code)
    ? (error.code as ZaloPersonalQrErrorCode)
    : "unknown"

/**
 * A re-scan of an account that has its own proxy logs in through it, so the
 * new session starts from the address it will be used from. A new account,
 * or one without a proxy, logs in from the server's own address.
 */
const readAccountProxyUrl = async (session: {
  workspaceId: string
  accountId?: string | null
}): Promise<string | null> => {
  if (!session.accountId) {
    return null
  }
  const row = await integrationZaloPersonalService.findById({
    id: session.accountId,
    workspaceId: session.workspaceId,
  })
  return await readZaloProxyUrl(row.auth as ZaloPersonalAuthValue)
}

/**
 * Drives one QR login: publishes the QR and the scan to the login's Redis
 * state, then stores the session as a channel of the workspace. Never
 * throws for a login that simply ended (expired, declined, cancelled, the
 * account held elsewhere): that is the login's outcome, not a job failure,
 * and a retry would show the user a QR they did not ask for.
 */
export const processZaloPersonalQrLogin = async (
  sessionId: string,
): Promise<void> => {
  const session = await zaloPersonalQrSessionStore.getById(sessionId)
  if (!session || TERMINAL_ZALO_PERSONAL_QR_STATUSES.has(session.status)) {
    return
  }
  if (await zaloPersonalQrSessionStore.isCancelRequested(sessionId)) {
    await zaloPersonalQrSessionStore.update(sessionId, { status: "cancelled" })
    return
  }

  const controller = new AbortController()
  activeLogins.add(controller)
  const cancelPoll = setInterval(() => {
    zaloPersonalQrSessionStore
      .isCancelRequested(sessionId)
      .then((cancelled) => {
        if (cancelled) {
          controller.abort()
        }
      })
      .catch(() => undefined)
  }, CANCEL_POLL_MS)

  try {
    const result = await runZaloQrLogin({
      signal: controller.signal,
      proxyUrl: await readAccountProxyUrl(session),
      onEvent: async (event) => {
        if (event.type === "qr") {
          await zaloPersonalQrSessionStore.update(sessionId, {
            status: "qr",
            qrImage: event.image,
            qrExpiresAt: new Date(event.expiresAt).toISOString(),
          })
          return
        }
        await zaloPersonalQrSessionStore.update(sessionId, {
          status: "scanned",
          qrImage: null,
          scannedName: event.displayName,
          scannedAvatar: event.avatar,
        })
      },
    })

    const ownerId = await workspaceMemberService.findOwnerUserIdByWorkspaceId({
      workspaceId: session.workspaceId,
    })
    if (!ownerId) {
      throw new Error(`Workspace ${session.workspaceId} has no owner`)
    }
    const auth = await buildZaloPersonalAuth(result.zaloUserId, result.session)
    const connected = await integrationZaloPersonalService.connectFromQr({
      workspaceId: session.workspaceId,
      ownerId,
      actorUserId: session.userId,
      zaloUserId: result.zaloUserId,
      auth,
      profile: result.profile,
    })
    // A backup only: the channel is already stored, so a failure here must
    // not report the login as failed.
    try {
      await userService.recordConnectionAuthorization({
        userId: session.userId,
        provider: "zaloPersonal",
        auth,
        phase: connected.reconnected
          ? "reconnectValidated"
          : "authorizationObtained",
        workspaceId: session.workspaceId,
      })
    } catch (error) {
      logger.warn(
        { err: error, workspaceId: session.workspaceId },
        "Could not back up the Zalo personal authorization",
      )
    }
    await zaloPersonalQrSessionStore.update(sessionId, {
      status: "connected",
      inboxId: connected.inboxId,
      integrationId: connected.integrationId,
      reconnected: connected.reconnected,
    })
    logger.info(
      {
        workspaceId: session.workspaceId,
        integrationId: connected.integrationId,
        reconnected: connected.reconnected,
      },
      "Zalo personal account connected by QR",
    )
  } catch (error) {
    if (error instanceof ZaloQrLoginError) {
      await zaloPersonalQrSessionStore.update(sessionId, {
        status: error.reason,
        ...(error.reason === "failed" ? { errorCode: "unknown" } : {}),
      })
      if (error.reason === "failed") {
        logger.warn(
          { err: normalizeError(error), workspaceId: session.workspaceId },
          "Zalo personal QR login failed",
        )
      }
      return
    }
    const errorCode = toErrorCode(error)
    if (errorCode === "unknown") {
      logger.error(
        { err: normalizeError(error), workspaceId: session.workspaceId },
        "Storing a Zalo personal QR login failed",
      )
    }
    await zaloPersonalQrSessionStore.update(sessionId, {
      status: "failed",
      errorCode,
    })
  } finally {
    clearInterval(cancelPoll)
    activeLogins.delete(controller)
  }
}

/** How long a login waits when this process already runs its share. */
const QR_LOGIN_DEFER_MS = 5000

/** Logins this process has taken on, counted before their first await. */
let runningLogins = 0

/**
 * Runs one QR login as a `low` job. A login waits minutes on a person, so a
 * process runs at most `ZALO_PERSONAL_QR_CONCURRENCY` of them and parks the
 * next one in the delayed set: logins never fill the slots that receipts,
 * echoes and media backfills share. Parking needs the worker's lock `token`;
 * without one the login runs.
 */
export const runZaloPersonalQrLoginJob = async (
  job: Pick<Job, "moveToDelayed">,
  token: string | undefined,
  data: LowJobZaloPersonalQrLogin["data"],
): Promise<void> => {
  if (runningLogins >= env.ZALO_PERSONAL_QR_CONCURRENCY && token) {
    await job.moveToDelayed(Date.now() + QR_LOGIN_DEFER_MS, token)
    throw new DelayedError()
  }
  runningLogins += 1
  try {
    const session = await zaloPersonalQrSessionStore.getById(data.sessionId)
    if (!session) {
      // Expired, or the builder writes to another Redis (REDIS_CACHE_URL).
      logger.warn(
        { sessionId: data.sessionId },
        "Zalo personal QR login session not found",
      )
      return
    }
    if (session.workspaceId !== data.workspaceId) {
      logger.warn(
        { sessionId: data.sessionId, workspaceId: data.workspaceId },
        "Zalo personal QR login job names another workspace",
      )
      return
    }
    await processZaloPersonalQrLogin(data.sessionId)
  } finally {
    runningLogins -= 1
  }
}
