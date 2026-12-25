import "server-only"

import {
  platformCredentialService,
  resolveTenantSettings,
  workspaceMemberService,
  workspaceService,
} from "@chatbotx.io/business"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import {
  connectSessionCancelledException,
  connectSessionExpiredException,
  credentialMissingException,
  notWorkspaceMemberException,
} from "@chatbotx.io/business/errors"
import type {
  ChannelType,
  CredentialType,
  IntegrationType,
} from "@chatbotx.io/database/partials"
import type {
  ConnectSessionModel,
  WorkspaceModel,
} from "@chatbotx.io/database/types"
import {
  BRANDING_TITLE,
  getBrandingUrl,
} from "@/features/integration-webchat/lib"
import { logger } from "@/lib/log"
import {
  checkWorkspaceOwnerAccess,
  workspaceAccessDenialException,
} from "@/lib/workspace/authorize-workspace-access"
import { isActionableConnectFailure } from "./connect-error-code"

// Not exported — only used internally to build `ResolvedConnectSession` below.
type ConnectBrandingMenuEntry = {
  label: string
  type: "url"
  url: string
}

export type ConnectSessionRequest<T extends CredentialType> = {
  userId: string
  sessionId: string
  credentialType: T
  /**
   * Asked when the owner has no `credentialType` credential: `true` accepts the
   * session anyway (the channel's own fallback, e.g. an account-owned app).
   * The resolved credential itself is only an existence check here.
   */
  credentialFallback?: (input: {
    session: ConnectSessionModel
    ownerId: string
  }) => Promise<boolean>
  /** The provider this caller expects the session to belong to — a mismatch is treated the same as a missing session, see below. */
  expectedProvider: IntegrationType
  brandingChannel: ChannelType
}

export type ResolvedConnectSession = {
  session: ConnectSessionModel
  workspace: WorkspaceModel
  brandingMenuEntry: ConnectBrandingMenuEntry
}

/** What `resolveConnectSessionCore`/`resolveConnectSessionForSelect` resolve — session + workspace, with no credential/branding lookup. */
export type ResolvedConnectSessionBinding = {
  session: ConnectSessionModel
  workspace: WorkspaceModel
}

/**
 * Session row + workspace binding shared by both the full per-account
 * connect resolve below and the lighter `resolveConnectSessionForSelect` —
 * a select/picker page needs none of the credential/branding lookups below,
 * only confirmation the session is this user's, still selectable, and the
 * workspace is in good standing.
 *
 * `session.actorUserId`/`status`/`purpose`/`provider` are checked against
 * the caller's expectations up front, all folded into the same
 * `connectSessionExpiredException` a missing/stale session would throw — a
 * mismatch here (another user's session, the wrong provider, a session
 * already completed/failed/cancelled) must read identically to "this
 * session doesn't exist" rather than leaking that someone else's session
 * is in a particular state. The `ConnectSession` id is NOT a capability
 * token by itself (see `ConnectSessionService.findById`'s own doc) — this
 * binding check is what makes a workspace-unscoped lookup by id safe.
 */
async function resolveConnectSessionCore(props: {
  userId: string
  sessionId: string
  expectedProvider: IntegrationType
}): Promise<ResolvedConnectSessionBinding> {
  const session = await connectSessionService.findById(props.sessionId)
  if (!session) {
    throw connectSessionExpiredException(
      "Your connect session expired. Please start again.",
    )
  }

  // The actor/provider binding is checked BEFORE the cancelled-session
  // short-circuit below — otherwise someone who merely guesses another
  // user's session id would learn, via the distinct "cancelled" exception,
  // that THAT session specifically was cancelled (and get quietly
  // redirected to its `returnUrl`) without ever passing the ownership
  // check. A mismatch here reads identically to every other "not your
  // session" case. The diagnostic (status/provider/errorCode) is logged
  // server-side only — never embedded in a thrown message a caller could
  // surface to the client.
  if (
    session.actorUserId !== props.userId ||
    session.provider !== props.expectedProvider
  ) {
    logger.warn(
      {
        sessionId: props.sessionId,
        expectedProvider: props.expectedProvider,
        provider: session.provider,
      },
      "resolveConnectSession: session does not belong to this actor/provider",
    )
    throw connectSessionExpiredException(
      "Your connect session expired. Please start again.",
    )
  }

  if (session.status === "failed" && session.errorCode === "provider_denied") {
    throw connectSessionCancelledException()
  }

  if (
    session.status !== "awaiting_selection" ||
    session.purpose !== "connect"
  ) {
    logger.warn(
      {
        sessionId: props.sessionId,
        status: session.status,
        purpose: session.purpose,
        errorCode: session.errorCode,
      },
      "resolveConnectSession: session not in a resolvable state",
    )
    const expired = connectSessionExpiredException(
      "Your connect session expired. Please start again.",
    )
    // Ownership is already proven above, so the caller may learn which
    // workspace their OWN session belonged to (so the error page keeps it and
    // a retry connects there instead of creating a workspace) and why it
    // failed — "no Pages were shared" is actionable, "expired" is not. Same
    // exception code, so every other caller is unaffected.
    expired.data = { workspaceId: session.workspaceId }
    if (
      session.status === "failed" &&
      session.errorCode &&
      isActionableConnectFailure(session.errorCode)
    ) {
      expired.data.failureCode = session.errorCode
    }
    throw expired
  }

  // `find` (not `findById`) — a vanished workspace must read the same as
  // "not a member of it" (a session error), not fall through to a generic
  // item-level `failed/unknown` outcome from an uncaught `notFoundException`.
  // Independent of each other (both keyed off `session.workspaceId` alone),
  // so they run concurrently rather than one after the other.
  const [workspace, isMember] = await Promise.all([
    workspaceService.find({ where: { id: session.workspaceId } }),
    workspaceMemberService.isMember({
      workspaceId: session.workspaceId,
      userId: props.userId,
    }),
  ])
  if (!workspace) {
    throw notWorkspaceMemberException()
  }
  if (!isMember) {
    throw notWorkspaceMemberException()
  }

  const denialReason = await checkWorkspaceOwnerAccess({
    ownerId: workspace.ownerId,
  })
  if (denialReason) {
    // Membership is proven, so the error page may keep this workspace: a
    // retry from there must not fall into the first-workspace flow.
    const denial = workspaceAccessDenialException(denialReason)
    denial.data = { ...denial.data, workspaceId: workspace.id }
    throw denial
  }

  return { session, workspace }
}

/**
 * Lighter resolve for the three `channels/<channel>/select/page.tsx` Server
 * Components: they only read `session.targets` and `workspace.id`, never
 * the credential or branding menu entry — skipping those two network calls
 * shaves real latency off a page load that is otherwise pure read.
 */
export function resolveConnectSessionForSelect(props: {
  userId: string
  sessionId: string
  expectedProvider: IntegrationType
}): Promise<ResolvedConnectSessionBinding> {
  return resolveConnectSessionCore(props)
}

/**
 * Shared per-account connect steps: `ConnectSession` row (bound to this
 * user/provider by `resolveConnectSessionCore` above) → workspace +
 * membership → owner quota/trial gate → platform credential + branding menu
 * entry. Every per-account connect action (Messenger, Instagram direct,
 * Instagram-via-Facebook) starts here instead of re-implementing the same
 * checks.
 *
 * Superseded the pending-auth-cookie version of this module: the session row
 * already carries `workspaceId`/`provider`/`targets` (computed once by
 * `ConnectionService.completeAuthorization`/`listAndAttachCandidates`), so
 * there is no cookie to read and no live re-fetch of the provider's
 * page/account list — `session.targets` is that list.
 *
 * Every failure throws one of the session-level exceptions
 * (`connectSessionExpiredException`, `notWorkspaceMemberException`,
 * `workspaceAccessDenialException`, `credentialMissingException`) — callers
 * catch once and map through `toConnectSessionError`
 * (`@chatbotx.io/business/inbox/connect-outcome`), exactly like every other
 * step in the action.
 *
 * The channel is passed in as plain data (`credentialType`/`brandingChannel`)
 * — this module never hard-codes a channel literal, so it stays reusable
 * across every picker. The resolved credential/`platformOwnerId`/`appUrl`
 * are deliberately NOT part of `ResolvedConnectSession` — no connect action
 * reads them, only `credentialMissingException` for a missing one and the
 * already-built `brandingMenuEntry.url` for the app URL, so this only
 * checks existence and discards the values.
 */
export async function resolveConnectSession<T extends CredentialType>(
  props: ConnectSessionRequest<T>,
): Promise<ResolvedConnectSession> {
  const { session, workspace } = await resolveConnectSessionCore(props)

  const platformOwnerId = session.platformOwnerId
  if (!platformOwnerId) {
    throw credentialMissingException(
      "App credentials are not configured for this workspace.",
    )
  }

  // Independent of each other — both keyed off `platformOwnerId`/
  // `workspace.id` alone — so they run concurrently.
  const [credential, { appUrl }] = await Promise.all([
    platformCredentialService.resolveForOwner({
      ownerId: platformOwnerId,
      type: props.credentialType,
    }),
    resolveTenantSettings({ workspaceId: workspace.id }),
  ])
  if (
    !(
      credential ||
      (await props.credentialFallback?.({
        session,
        ownerId: workspace.ownerId,
      }))
    )
  ) {
    throw credentialMissingException(
      "App credentials are not configured for this workspace.",
    )
  }

  const brandingMenuEntry: ConnectBrandingMenuEntry = {
    label: BRANDING_TITLE,
    type: "url",
    url: getBrandingUrl(props.brandingChannel, appUrl),
  }

  return {
    session,
    workspace,
    brandingMenuEntry,
  }
}
