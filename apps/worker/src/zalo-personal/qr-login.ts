import {
  integrationZaloPersonalService,
  TERMINAL_ZALO_PERSONAL_QR_STATUSES,
  userService,
  workspaceMemberService,
  type ZaloPersonalQrErrorCode,
  zaloPersonalQrSessionStore,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { buildZaloPersonalAuth } from "@chatbotx.io/integration-zalo-personal"
import {
  runZaloQrLogin,
  ZaloQrLoginError,
} from "@chatbotx.io/integration-zalo-personal/runtime"
import { normalizeError } from "universal-error-normalizer"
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
