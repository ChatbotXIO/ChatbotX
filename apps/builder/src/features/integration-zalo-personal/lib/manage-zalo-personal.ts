import {
  coexistService,
  integrationZaloPersonalService,
  workspaceService,
  type ZaloPersonalQrSession,
  zaloPersonalQrSessionStore,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import {
  ChatbotXException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import type { ZaloPersonalAuthValue } from "@chatbotx.io/integration-zalo-personal"
import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import {
  ZaloPersonalJobAction,
  zaloPersonalQrLoginJobId,
  zaloPersonalQueue,
} from "@chatbotx.io/worker-config"
import { resolveConnectOwnerId } from "@/features/channel-connect/lib/resolve-connect-owner"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import { integrations } from "@/integration"
import { logger } from "@/lib/log"
import type {
  ZaloPersonalHistorySyncResource,
  ZaloPersonalQrLoginResource,
} from "../schema/resource"

type AccountRef = { workspaceId: string; id: string }

/**
 * Zalo's answers become typed errors the API and the UI can explain. The
 * session ones point the caller at a new QR scan.
 */
export const toZaloPersonalRequestError = (error: unknown): unknown => {
  if (!(error instanceof ChannelError)) {
    return error
  }
  switch (error.category) {
    case ChannelErrorCategory.AUTH_FAILED:
      return new ChatbotXException(
        "Zalo no longer accepts this account's login. Scan a new QR code (zaloPersonal.startQrLogin).",
        "zaloPersonalSessionExpired",
        409,
      )
    case ChannelErrorCategory.RATE_LIMITED:
      return new ChatbotXException(
        "Zalo is limiting this account. Wait a while before trying again.",
        "zaloPersonalRateLimited",
        429,
      )
    case ChannelErrorCategory.NETWORK_ERROR:
      return new ChatbotXException(
        "Could not reach Zalo. Try again shortly.",
        "zaloPersonalUnavailable",
        503,
      )
    default:
      return new ChatbotXException(
        `Zalo refused the request: ${error.message}`,
        "zaloPersonalRequestFailed",
        400,
      )
  }
}

const runZaloCall = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call()
  } catch (error) {
    throw toZaloPersonalRequestError(error)
  }
}

export const toQrLoginResource = (
  session: ZaloPersonalQrSession,
): ZaloPersonalQrLoginResource => ({
  id: session.id,
  status: session.status,
  qrImage: session.qrImage,
  qrExpiresAt: session.qrExpiresAt,
  scannedName: session.scannedName,
  inboxId: session.inboxId,
  accountId: session.integrationId,
  reconnected: session.reconnected,
  errorCode: session.errorCode,
})

/**
 * A workspace-token call acts as the workspace owner; a signed-in user goes
 * through the shared access + quota gate of every direct channel connect.
 */
const resolveActor = async (props: {
  workspaceId: string
  user: Pick<UserModel, "id" | "email"> | null
}): Promise<{ ownerId: string; actorUserId: string }> => {
  if (props.user) {
    const ownerId = await resolveConnectOwnerId({
      workspaceId: props.workspaceId,
      user: props.user,
    })
    return { ownerId, actorUserId: props.user.id }
  }
  const workspace = await workspaceService.findOrFail({
    where: { id: props.workspaceId },
  })
  return { ownerId: workspace.ownerId, actorUserId: workspace.ownerId }
}

/**
 * Starts a QR login: the worker produces the QR within a few seconds; poll
 * `getZaloPersonalQrLogin` for it. A new login replaces the workspace's
 * previous one.
 */
export async function startZaloPersonalQrLogin(props: {
  workspaceId: string
  user: Pick<UserModel, "id" | "email"> | null
}): Promise<ZaloPersonalQrLoginResource> {
  const { actorUserId } = await resolveActor(props)
  await assertChannelCreatable(props.workspaceId, "zaloPersonal")
  const session = await zaloPersonalQrSessionStore.create({
    workspaceId: props.workspaceId,
    userId: actorUserId,
  })
  await zaloPersonalQueue.add(
    ZaloPersonalJobAction.qrLogin,
    { type: ZaloPersonalJobAction.qrLogin, data: { sessionId: session.id } },
    { jobId: zaloPersonalQrLoginJobId(session.id) },
  )
  return toQrLoginResource(session)
}

export async function getZaloPersonalQrLogin(props: {
  workspaceId: string
  id: string
}): Promise<ZaloPersonalQrLoginResource> {
  const session = await zaloPersonalQrSessionStore.get(props)
  if (!session) {
    throw new ChatbotXException(
      "QR login not found or expired",
      "notFound",
      404,
    )
  }
  return toQrLoginResource(session)
}

export async function cancelZaloPersonalQrLogin(props: {
  workspaceId: string
  id: string
}): Promise<ZaloPersonalQrLoginResource> {
  const session = await zaloPersonalQrSessionStore.get(props)
  if (!session) {
    throw new ChatbotXException(
      "QR login not found or expired",
      "notFound",
      404,
    )
  }
  await zaloPersonalQrSessionStore.requestCancel(session.id)
  const updated = await zaloPersonalQrSessionStore.update(session.id, {
    status: "cancelled",
  })
  return toQrLoginResource(updated ?? session)
}

const loadAuth = async (
  ref: AccountRef,
): Promise<{
  auth: ZaloPersonalAuthValue
  zaloUserId: string
  inboxId: string
}> => {
  const row = await integrationZaloPersonalService.findById(ref)
  return {
    auth: row.auth as ZaloPersonalAuthValue,
    zaloUserId: row.zaloUserId,
    inboxId: row.inboxId,
  }
}

/** The login of a connected account; a paused or stopped one is refused. */
const loadActiveAuth = async (
  ref: AccountRef,
): Promise<ZaloPersonalAuthValue> => {
  const row = await integrationZaloPersonalService.findActiveById(ref)
  return row.auth as ZaloPersonalAuthValue
}

/**
 * Resumes an account Zalo stopped (`needs_reauth`) with the login it already
 * has: checks it with Zalo, then makes the account active so the worker
 * listens again. A login Zalo refuses needs a new QR scan instead.
 */
export async function reconnectZaloPersonalAccount(ref: AccountRef) {
  const { auth, zaloUserId } = await loadAuth(ref)
  const verified = await runZaloCall(() =>
    integrations.zaloPersonal.runAction("verifySession", { auth }),
  )
  if (verified.zaloUserId !== zaloUserId) {
    throw new ChatbotXException(
      "The stored login belongs to another Zalo account. Scan a new QR code.",
      "zaloPersonalSessionExpired",
      409,
    )
  }
  await integrationZaloPersonalService.reactivate(ref)
  await auditService.record({
    action: "connect",
    detail: `reconnected the Zalo personal account (#${ref.id})`,
  })
  return await integrationZaloPersonalService.getWithStatus(ref)
}

/** Disconnects an account and its inbox; its stored login is deleted. */
export async function disconnectZaloPersonalAccount(
  ref: AccountRef,
): Promise<void> {
  const workspace = await workspaceService.findById({ id: ref.workspaceId })
  await integrationZaloPersonalService.disconnect({
    workspaceId: ref.workspaceId,
    id: ref.id,
    ownerId: workspace.ownerId,
  })
  await auditService.record({
    action: "disconnect",
    detail: `disconnected the Zalo personal account (#${ref.id})`,
  })
}

export async function findZaloPersonalUser(
  props: AccountRef & { phoneNumber: string },
) {
  const auth = await loadActiveAuth(props)
  const user = await runZaloCall(() =>
    integrations.zaloPersonal.runAction("findUserByPhone", {
      auth,
      phoneNumber: props.phoneNumber,
    }),
  )
  return user
    ? {
        found: true,
        user: {
          userId: user.uid,
          displayName: user.displayName,
          avatar: user.avatar,
        },
      }
    : { found: false, user: null }
}

export async function sendZaloPersonalFriendRequest(
  props: AccountRef & { userId: string; message: string },
): Promise<void> {
  const auth = await loadActiveAuth(props)
  await runZaloCall(() =>
    integrations.zaloPersonal.runAction("sendFriendRequest", {
      auth,
      userId: props.userId,
      message: props.message,
    }),
  )
  logger.info(
    { workspaceId: props.workspaceId, accountId: props.id },
    "Zalo personal friend request sent",
  )
}

const HISTORY_CHANNEL = "zaloPersonal" as const

/** The worker's `currentStep` once the phone is sending messages. */
const RECEIVING_STEP = "phone_receiving"

const toHistoryPhase = (run: {
  status: string
  currentStep: string | null
}): NonNullable<ZaloPersonalHistorySyncResource["run"]>["phase"] => {
  if (run.status === "init") {
    return "waiting_listener"
  }
  if (run.status === "running") {
    return run.currentStep === RECEIVING_STEP ? "syncing" : "waiting_phone"
  }
  return "done"
}

/**
 * Whether old message sync is on for an account, and its newest run. Shared
 * by the public API and the builder.
 */
export async function getZaloPersonalHistorySync(
  ref: AccountRef,
): Promise<ZaloPersonalHistorySyncResource> {
  const scope = {
    workspaceId: ref.workspaceId,
    integrationId: ref.id,
    channel: HISTORY_CHANNEL,
  }
  const integration = await coexistService.findIntegrationForCoexist(scope)
  if (integration?.channel !== HISTORY_CHANNEL) {
    throw notFoundException("Zalo personal account not found")
  }
  const run = await coexistService.findLatestRun(scope)
  return {
    enabled: integration.coexistEnabled,
    aiReadsSyncedHistory: integration.coexistAiReadsSyncedHistory,
    run: run
      ? {
          id: run.id,
          status: run.status,
          phase: toHistoryPhase(run),
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          chatsTotal: run.totalScan ?? 0,
          chatsDone: run.currentScan ?? 0,
          importedContactCount: run.importedContactCount,
          importedMessageCount: run.importedMessageCount,
          skippedCount: run.skippedCount,
          failedCount: run.failedCount,
          error: run.currentError,
        }
      : null,
  }
}

/**
 * Turns old message sync on (starting or reusing a run, which the account's
 * listener picks up within a minute) or off (stopping the live run).
 */
export async function setZaloPersonalHistorySync(
  props: AccountRef & { enabled: boolean; aiReadsSyncedHistory?: boolean },
): Promise<ZaloPersonalHistorySyncResource> {
  const scope = {
    workspaceId: props.workspaceId,
    integrationId: props.id,
    channel: HISTORY_CHANNEL,
  }
  const result = props.enabled
    ? await coexistService.enable({
        ...scope,
        triggerSource: "manual",
        // Left out = keep the stored choice; `enable` only writes a boolean.
        aiReadsSyncedHistory: props.aiReadsSyncedHistory,
      })
    : await coexistService.disable(scope)
  if (!result.success) {
    if (result.reason === "contact_import_running") {
      throw new ChatbotXException(
        "This account's contacts are still importing and its old message sync follows by itself: wait for it.",
        "coexistContactImportRunning",
        409,
      )
    }
    throw notFoundException("Zalo personal account not found")
  }
  await auditService.record({
    action: "update",
    detail: `${props.enabled ? "started" : "stopped"} old message sync for the Zalo personal account (#${props.id})`,
  })
  return await getZaloPersonalHistorySync(props)
}
