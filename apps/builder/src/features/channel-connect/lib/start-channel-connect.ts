import "server-only"

import {
  type WorkspaceQuotaConsumption,
  workspaceService,
} from "@chatbotx.io/business"
import "@chatbotx.io/business/audit"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  CONNECTION_REGISTRY,
  connectionService,
  failSession,
} from "@chatbotx.io/connections"
import type { DatabaseClient } from "@chatbotx.io/database/client"
import type { IntegrationType } from "@chatbotx.io/database/partials"
import type {
  ConnectSessionModel,
  WorkspaceModel,
} from "@chatbotx.io/database/types"
import type { InstagramLoginType } from "@chatbotx.io/integration-instagram/apis/login-type"
import type { ConnectSessionNextAction } from "@chatbotx.io/sdk"
import { getPublicUrlFromRequest } from "@chatbotx.io/utils"
import { notFound, redirect, unstable_rethrow } from "next/navigation"
import type { NextRequest } from "next/server"
import { resolveOAuthCredential } from "@/features/connections/lib/resolve-connect-credential"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"
import { getCurrentUserId } from "@/lib/auth/utils"
import { setConnectSessionBindingCookie } from "@/lib/connect-session-browser-binding"
import { logger } from "@/lib/log"
import { resolvePlatformOwnerId } from "@/lib/platform-credential-owner"
import {
  createChannelPath,
  createFirstWorkspace,
} from "@/lib/workspace/create-first-workspace"
import { startFailureErrorCode } from "./connect-error-code"
import {
  FORCE_OAUTH_PARAM,
  isForceOAuth,
  REPLACES_SESSION_PARAM,
} from "./connect-start-params"
import { tryReuseAuthorization } from "./reuse-authorization"

export type StartChannelConnectOptions = {
  provider: IntegrationType
  /** Instagram only: the login the person picked; the credential's default when unset. */
  instagramLoginType?: InstagramLoginType
  /** The select-page path to set as the session's (relative) `returnUrl`, once the session id is known. */
  selectPath: (sessionId: string) => string
}

/**
 * Where a connect that could not start lands; see `startFailureErrorCode`.
 * Keeps the workspace so a retry connects into it instead of the
 * first-workspace flow (which would try to create one): the request's own
 * `workspaceId` before a session exists, `session.workspaceId` after (a
 * first connect has just created that workspace).
 */
const startFailureRedirect = (
  workspaceId: string | undefined,
  err?: unknown,
): string =>
  createChannelPath({ error: startFailureErrorCode(err), workspaceId })

/**
 * Cancels the picker session "Add more" came from, so it stops counting toward
 * the workspace's session cap and its stored auth is cleared. Limited to the
 * caller's own session of this provider in the request's workspace: the id
 * comes from the URL, so anything else is ignored. Best effort: a failure
 * only leaves the session to expire.
 */
async function cancelReplacedSession(input: {
  sessionId: string
  workspaceId: string
  userId: string
  provider: IntegrationType
}): Promise<void> {
  try {
    const session = await connectSessionService.findByIdForWorkspace({
      id: input.sessionId,
      workspaceId: input.workspaceId,
    })
    if (
      session?.actorUserId === input.userId &&
      session.provider === input.provider &&
      !session.connectLinkId
    ) {
      await connectSessionService.cancel({
        id: session.id,
        workspaceId: session.workspaceId,
      })
    }
  } catch (err) {
    logger.warn(
      { err, sessionId: input.sessionId, workspaceId: input.workspaceId },
      "Failed to cancel the connect session being replaced",
    )
  }
}

/**
 * Shared GET-route body behind the `channels/<channel>[/create]/route.ts`
 * OAuth-start handlers (Instagram, Instagram-via-Facebook, Messenger): the
 * workspace-permission guard, platform owner, credential (resolved once,
 * before any workspace is created — a workspace must never be minted only to
 * 404 right after on a missing credential), the reuse of an already-granted
 * authorization for a provider that declares it (unless `forceOAuth=1`),
 * workspace resolve-or-create, `startSession`, the relative `updateReturnUrl`,
 * the `open_url` check, and error redirects. Every route is a thin wrapper
 * that supplies its own `provider`/`selectPath`.
 */
export async function startChannelConnect(
  req: NextRequest,
  options: StartChannelConnectOptions,
): Promise<never> {
  const { searchParams } = req.nextUrl
  const workspaceId = searchParams.get("workspaceId") ?? undefined

  if (workspaceId) {
    await requireWorkspacePermission(workspaceId, "superAdmin")
  }

  const userId = await getCurrentUserId()
  if (!userId) {
    notFound()
  }

  const platformOwnerId = await resolvePlatformOwnerId({ userId, workspaceId })

  // Resolved BEFORE the workspace: a missing credential must 404 without
  // ever minting a workspace for the user's first channel attempt —
  // otherwise a credential-less retry leaves an orphan empty workspace
  // behind every time.
  const resolved = await resolveOAuthCredential({
    provider: options.provider,
    ownerId: platformOwnerId,
    instagramLoginType: options.instagramLoginType,
  })
  if (!resolved) {
    notFound()
  }

  // After the credential check: a start that ends in a 404 must not have
  // cancelled the picker the person came from.
  const replacedSessionId = searchParams.get(REPLACES_SESSION_PARAM)
  if (workspaceId && replacedSessionId) {
    await cancelReplacedSession({
      sessionId: replacedSessionId,
      workspaceId,
      userId,
      provider: options.provider,
    })
  }

  // Resolved lazily and once. Reuse needs the workspace only when a token is
  // reusable (it mints its own session there); otherwise a first-channel
  // workspace is created inside `startSession`'s own transaction below, so a
  // failed start rolls it back instead of leaving an empty orphan workspace.
  // The create helper reuses only an empty workspace, so replaying this GET
  // never selects a workspace that already has a channel.
  let targetWorkspacePromise: Promise<WorkspaceModel> | undefined
  const resolveTargetWorkspace = () => {
    targetWorkspacePromise ??= workspaceId
      ? workspaceService.findById({ id: workspaceId })
      : createFirstWorkspace(userId)
    return targetWorkspacePromise
  }

  const reuseAuthorization = isForceOAuth(searchParams.get(FORCE_OAUTH_PARAM))
    ? undefined
    : CONNECTION_REGISTRY[options.provider]?.provider.reuseAuthorization
  if (reuseAuthorization) {
    try {
      const reuse = await tryReuseAuthorization({
        provider: options.provider,
        userId,
        platformOwnerId,
        resolveTargetWorkspace,
        callbackUrl: resolved.callbackUrl,
        credential: resolved.credential,
        reuseAuthorization,
        selectPath: options.selectPath,
      })
      if (reuse.type === "redirect") {
        redirect(reuse.url)
      }
    } catch (err) {
      // A plan-limit redirect from `createFirstWorkspace` keeps propagating.
      unstable_rethrow(err)
      // Reuse is only a shortcut: whatever fails, the normal start below runs.
      const logContext = { err, provider: options.provider, workspaceId }
      const message =
        "Reusing an authorization failed; starting the provider dialog instead"
      if (err instanceof ChatbotXException) {
        logger.warn(logContext, message)
      } else {
        logger.error(logContext, message)
      }
    }
  }

  const sessionStartBase = {
    provider: options.provider,
    purpose: "connect" as const,
    credential: resolved.credential,
    callbackUrl: resolved.callbackUrl,
    actorUserId: userId,
    platformOwnerId,
    originHost: new URL(getPublicUrlFromRequest(req)).host,
    // The person's own browser round trip: only it may finish the callback.
    bindToBrowser: true,
  }

  let session: ConnectSessionModel
  let nextAction: ConnectSessionNextAction
  let browserBindingSecret: string | null
  try {
    const started = await connectionService.startSession(
      workspaceId || targetWorkspacePromise
        ? {
            ...sessionStartBase,
            workspaceId: (await resolveTargetWorkspace()).id,
          }
        : {
            ...sessionStartBase,
            createWorkspace: (
              tx: DatabaseClient,
              quotaConsumption: WorkspaceQuotaConsumption,
            ) => createFirstWorkspace(userId, tx, quotaConsumption),
          },
    )
    session = started.session
    nextAction = started.nextAction
    browserBindingSecret = started.browserBindingSecret
  } catch (err) {
    // `createFirstWorkspace` (either awaited above via
    // `resolveTargetWorkspace` once reuse created the workspace, or run as `startSession`'s own
    // `createWorkspace` callback inside its transaction) redirects straight
    // to a plan-limit error page itself on a known `ChatbotXException`
    // (`workspaceLimitReached`/`trialExpired`/`macLimitReached`) — that
    // `redirect()` throws a `NEXT_REDIRECT` control-flow error, which
    // reaches this `catch` same as a real failure. `unstable_rethrow` lets
    // it keep propagating instead of being logged and replaced with the
    // generic `startFailureRedirect` here, which would otherwise mask the
    // specific plan-limit message with a misleading "session expired" one.
    unstable_rethrow(err)
    // Reuse may already have created the first workspace (it is committed, not
    // part of `startSession`'s transaction), so keep it for the retry.
    const failedWorkspaceId =
      workspaceId ?? (await targetWorkspacePromise?.catch(() => undefined))?.id
    logger.error(
      { err, provider: options.provider, workspaceId: failedWorkspaceId },
      "Failed to start a channel connect session",
    )
    redirect(startFailureRedirect(failedWorkspaceId, err))
  }

  // Set in a follow-up call, not passed into `startSession` itself — the
  // select-page redirect target needs the session's own id, which isn't
  // known until `startSession` returns. Always application-relative
  // (`validateReturnUrl` rejects an absolute value); the callback resolves
  // it against its own public origin before using it.
  try {
    await connectSessionService.updateReturnUrl({
      id: session.id,
      returnUrl: options.selectPath(session.id),
    })
  } catch (err) {
    logger.error(
      { err, sessionId: session.id, provider: options.provider },
      "Failed to set the connect session return URL",
    )
    await failSession(session, "internal_error")
    redirect(startFailureRedirect(session.workspaceId))
  }

  if (nextAction.type !== "open_url") {
    logger.error(
      { sessionId: session.id, nextAction, provider: options.provider },
      `Unexpected connect next action for ${options.provider}`,
    )
    await failSession(session, "internal_error")
    redirect(startFailureRedirect(session.workspaceId))
  }

  await setConnectSessionBindingCookie(session, browserBindingSecret)
  redirect(nextAction.url)
}
