import {
  integrationTiktokPersonalService,
  type TiktokPersonalAccountWithStatus,
  type TiktokPersonalQrSession,
  tiktokPersonalQrSessionStore,
  workspaceService,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import type { TiktokPersonalAuthValue } from "@chatbotx.io/integration-tiktok-personal"
import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { enqueueTiktokPersonalQrLogin } from "@chatbotx.io/worker-config"
import { resolveConnectOwnerId } from "@/features/channel-connect/lib/resolve-connect-owner"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import { integrations } from "@/integration"
import type {
  TiktokPersonalAccountResource,
  TiktokPersonalQrLoginResource,
} from "../schema/resource"

type AccountRef = { workspaceId: string; id: string }

/**
 * TikTok's answers become typed errors the API and the UI can explain. The
 * session one points the caller at a new QR scan.
 */
export const toTiktokPersonalRequestError = (error: unknown): unknown => {
  if (!(error instanceof ChannelError)) {
    return error
  }
  switch (error.category) {
    case ChannelErrorCategory.AUTH_FAILED:
      return new ChatbotXException(
        "TikTok no longer accepts this account's login. Scan a new QR code (tiktokPersonal.startQrLogin).",
        "tiktokPersonalSessionExpired",
        409,
      )
    case ChannelErrorCategory.NETWORK_ERROR:
      return new ChatbotXException(
        "Could not reach TikTok. Try again shortly.",
        "tiktokPersonalUnavailable",
        503,
      )
    default:
      return new ChatbotXException(
        `TikTok refused the request: ${error.message}`,
        "tiktokPersonalRequestFailed",
        400,
      )
  }
}

const runTiktokCall = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call()
  } catch (error) {
    throw toTiktokPersonalRequestError(error)
  }
}

const toAccountResource = (
  row: TiktokPersonalAccountWithStatus,
): TiktokPersonalAccountResource => ({ ...row })

/** The workspace's accounts, for the list in the UI and the public API. */
export async function listTiktokPersonalAccounts(props: {
  workspaceId: string
}): Promise<TiktokPersonalAccountResource[]> {
  const rows = await integrationTiktokPersonalService.listWithStatus(props)
  return rows.map(toAccountResource)
}

export async function getTiktokPersonalAccount(
  ref: AccountRef,
): Promise<TiktokPersonalAccountResource> {
  return toAccountResource(
    await integrationTiktokPersonalService.getWithStatus(ref),
  )
}

export const toQrLoginResource = (
  session: TiktokPersonalQrSession,
): TiktokPersonalQrLoginResource => ({
  id: session.id,
  status: session.status,
  qrImage: session.qrImage,
  qrExpiresAt: session.qrExpiresAt,
  inboxId: session.inboxId,
  accountId: session.integrationId,
  reconnected: session.reconnected,
  errorCode: session.errorCode,
})

/**
 * A workspace-token call acts as the workspace owner; a signed-in user goes
 * through the shared access + quota gate of every direct channel connect.
 */
const resolveActorUserId = async (props: {
  workspaceId: string
  user: Pick<UserModel, "id" | "email"> | null
}): Promise<string> => {
  if (props.user) {
    await resolveConnectOwnerId({
      workspaceId: props.workspaceId,
      user: props.user,
    })
    return props.user.id
  }
  const workspace = await workspaceService.findOrFail({
    where: { id: props.workspaceId },
  })
  return workspace.ownerId
}

/**
 * Starts a QR login: the worker opens TikTok's QR page and publishes the QR
 * within seconds; poll `getTiktokPersonalQrLogin` for it. A new login
 * replaces the workspace's previous one.
 */
export async function startTiktokPersonalQrLogin(props: {
  workspaceId: string
  user: Pick<UserModel, "id" | "email"> | null
}): Promise<TiktokPersonalQrLoginResource> {
  const actorUserId = await resolveActorUserId(props)
  await assertChannelCreatable(props.workspaceId, "tiktokPersonal")
  const session = await tiktokPersonalQrSessionStore.create({
    workspaceId: props.workspaceId,
    userId: actorUserId,
  })
  await enqueueTiktokPersonalQrLogin({
    sessionId: session.id,
    workspaceId: props.workspaceId,
  })
  return toQrLoginResource(session)
}

const qrLoginNotFound = () =>
  new ChatbotXException("QR login not found or expired", "notFound", 404)

export async function getTiktokPersonalQrLogin(props: {
  workspaceId: string
  id: string
}): Promise<TiktokPersonalQrLoginResource> {
  const session = await tiktokPersonalQrSessionStore.get(props)
  if (!session) {
    throw qrLoginNotFound()
  }
  return toQrLoginResource(session)
}

export async function cancelTiktokPersonalQrLogin(props: {
  workspaceId: string
  id: string
}): Promise<TiktokPersonalQrLoginResource> {
  const session = await tiktokPersonalQrSessionStore.get(props)
  if (!session) {
    throw qrLoginNotFound()
  }
  await tiktokPersonalQrSessionStore.requestCancel(session.id)
  const updated = await tiktokPersonalQrSessionStore.update(session.id, {
    status: "cancelled",
  })
  return toQrLoginResource(updated ?? session)
}

/**
 * Resumes a stopped account with the login it already has, after checking it
 * with TikTok. A login TikTok refuses needs a new QR scan instead.
 */
export async function reconnectTiktokPersonalAccount(
  ref: AccountRef,
): Promise<TiktokPersonalAccountResource> {
  const row = await integrationTiktokPersonalService.findById(ref)
  const auth = row.auth as TiktokPersonalAuthValue
  const verified = await runTiktokCall(() =>
    integrations.tiktokPersonal.runAction("verifySession", { auth }),
  )
  if (verified.tiktokUserId !== row.tiktokUserId) {
    throw new ChatbotXException(
      "The stored login belongs to another TikTok account. Scan a new QR code.",
      "tiktokPersonalSessionExpired",
      409,
    )
  }
  await integrationTiktokPersonalService.reactivate(ref)
  await auditService.record({
    action: "connect",
    detail: `reconnected the TikTok personal account (#${ref.id})`,
  })
  return await getTiktokPersonalAccount(ref)
}

export async function disconnectTiktokPersonalAccount(
  ref: AccountRef,
): Promise<void> {
  const workspace = await workspaceService.findById({ id: ref.workspaceId })
  await integrationTiktokPersonalService.disconnect({
    workspaceId: ref.workspaceId,
    id: ref.id,
    ownerId: workspace.ownerId,
  })
  await auditService.record({
    action: "disconnect",
    detail: `disconnected the TikTok personal account (#${ref.id})`,
  })
}
