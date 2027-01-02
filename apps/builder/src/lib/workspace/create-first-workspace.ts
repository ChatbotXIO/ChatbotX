import {
  templateInstallIntentService,
  userService,
  type WorkspaceQuotaConsumption,
  workspaceService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { DatabaseClient } from "@chatbotx.io/database/client"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { redirect } from "next/navigation"
import type { MessageKey } from "@/features/channel-connect/lib/message-key"
import { resolveRequestTenantId } from "@/lib/tenant/request-tenant"

const DEFAULT_WORKSPACE_NAME = "New Workspace"

/** Query param `/channels/create` reads to explain why a channel connect could not start. */
const CREATE_CHANNEL_ERROR_PARAM = "error"

/**
 * Known failures keyed by `ChatbotXException.code` or connect-flow error code
 * → the copy `/channels/create` shows for them. Any other error keeps
 * propagating, so an unexpected failure is never dressed up as a known error.
 */
export const CREATE_CHANNEL_ERROR_MESSAGE_KEYS = {
  workspaceLimitReached: "channels.connectMany.reason.workspaceLimit",
  trialExpired: "channels.connectMany.sessionError.trialExpired",
  macLimitReached: "channels.connectMany.sessionError.macLimitReached",
  sessionExpired: "channels.connectMany.sessionError.sessionExpired",
  noPages: "channels.connectMany.sessionError.noPages",
  noInstagramAccounts: "channels.connectMany.sessionError.noInstagramAccounts",
  exchangeFailed: "channels.connectMany.sessionError.exchangeFailed",
  providerError: "channels.connectMany.sessionError.providerError",
  notMember: "channels.connectMany.sessionError.notMember",
  connectFailed: "channels.connectMany.sessionError.connectFailed",
  tooManyAttempts: "channels.connectMany.sessionError.tooManyAttempts",
} as const satisfies Record<string, MessageKey>

export type CreateChannelErrorCode =
  keyof typeof CREATE_CHANNEL_ERROR_MESSAGE_KEYS

export function isCreateChannelErrorCode(
  value: unknown,
): value is CreateChannelErrorCode {
  return (
    typeof value === "string" &&
    Object.hasOwn(CREATE_CHANNEL_ERROR_MESSAGE_KEYS, value)
  )
}

/**
 * The `/channels/create` URL. With a `workspaceId` the picker connects into
 * that workspace; without one it is the "first/new workspace" flow, which
 * creates a workspace. So a failure inside a workspace MUST keep its id, or
 * the user's retry would try to create a workspace (and can hit the plan's
 * workspace limit) instead of connecting where they were.
 */
export function createChannelPath(params: {
  error?: CreateChannelErrorCode
  workspaceId?: string | null
}): string {
  const query = new URLSearchParams()
  if (params.workspaceId) {
    query.set("workspaceId", params.workspaceId)
  }
  if (params.error) {
    query.set(CREATE_CHANNEL_ERROR_PARAM, params.error)
  }
  const search = query.toString()
  return search ? `/channels/create?${search}` : "/channels/create"
}

function createChannelErrorPath(code: CreateChannelErrorCode): string {
  return createChannelPath({ error: code })
}

/** The `/channels/create` path for a known plan-limit failure, or `null` when the error must keep propagating. */
function createChannelErrorPathFor(error: unknown): string | null {
  if (
    error instanceof ChatbotXException &&
    isCreateChannelErrorCode(error.code)
  ) {
    return createChannelErrorPath(error.code)
  }
  return null
}

interface FirstWorkspaceOptions {
  name?: string
  quotaConsumption?: WorkspaceQuotaConsumption
  tx?: DatabaseClient
}

/**
 * Shared by the exported helpers below. The `/` page, the channel start routes
 * and the OAuth callback reach it with only a session, which the cookie cache
 * keeps readable for up to 5 minutes after the account asked for deletion. So
 * that is checked in the database here, and such an account is redirected to
 * the deletion-requested page.
 */
async function callEnsureWorkspace(
  userId: string,
  method: "ensureFirstForOwner" | "ensureConnectTargetForOwner",
  {
    tx,
    quotaConsumption,
    name = DEFAULT_WORKSPACE_NAME,
  }: FirstWorkspaceOptions,
): Promise<WorkspaceModel> {
  const user = await userService.findById(userId)
  if (user?.deletionRequestedAt) {
    redirect("/account/delete?requested=1")
  }
  return await workspaceService[method]({
    ownerId: userId,
    name,
    tx,
    quotaConsumption,
    // Server-resolved from the request host: decides tenant vs root for a reseller owner.
    hostTenantId: await resolveRequestTenantId(),
  })
}

/**
 * `createFirstWorkspace` without its plan-limit redirect: that failure keeps
 * propagating as its `ChatbotXException`, for a caller (the WhatsApp start
 * route) that returns it to its own page.
 */
export async function ensureConnectWorkspace(
  userId: string,
  tx?: DatabaseClient,
  quotaConsumption?: WorkspaceQuotaConsumption,
): Promise<WorkspaceModel> {
  return await callEnsureWorkspace(userId, "ensureConnectTargetForOwner", {
    tx,
    quotaConsumption,
  })
}

/**
 * Same as `createFirstWorkspace`, but any known create failure (workspace
 * limit, trial expired, MAC limit) yields `null` instead of a redirect to
 * `/channels/create`. Unknown errors keep propagating.
 */
export async function ensureFirstWorkspace(
  userId: string,
  options: Pick<FirstWorkspaceOptions, "name"> = {},
): Promise<WorkspaceModel | null> {
  // The home page is no share-page flow: its default workspace gets no template choice.
  await templateInstallIntentService.clear(userId)
  try {
    return await callEnsureWorkspace(userId, "ensureFirstForOwner", options)
  } catch (error) {
    if (createChannelErrorPathFor(error)) {
      return null
    }
    throw error
  }
}

/**
 * Channel-connect path: an empty workspace is reused before a new one is
 * created. This keeps replayed GET requests idempotent without redirecting a
 * new channel into an existing workspace that already has an Inbox.
 *
 * Shared by the legacy JSON-state OAuth callback
 * (`app/integrations/[...integration]/callback.ts`) and
 * `startChannelConnect` (`features/channel-connect/lib/start-channel-
 * connect.ts`, itself shared by the Instagram, Instagram-via-Facebook, and
 * Messenger connect-start routes) so every caller turns a plan-limit
 * failure into a redirect back to `/channels/create` with a translated
 * message, never a bare 500.
 *
 * Accepts an optional `tx`: `startChannelConnect`'s plain OAuth-start
 * path (no reusable authorization) passes `connectionService.startSession`'s
 * own transaction through here instead of resolving a workspace up front,
 * so this insert and the `ConnectSession` it's starting commit or roll
 * back together — a connect attempt that fails before ever reaching the
 * provider never leaves an empty orphan workspace behind.
 */
export async function createFirstWorkspace(
  userId: string,
  tx?: DatabaseClient,
  quotaConsumption?: WorkspaceQuotaConsumption,
) {
  try {
    return await ensureConnectWorkspace(userId, tx, quotaConsumption)
  } catch (error) {
    const errorPath = createChannelErrorPathFor(error)
    if (!errorPath) {
      throw error
    }
    return redirect(errorPath)
  }
}
