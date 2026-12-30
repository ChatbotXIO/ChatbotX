import { connectLinkService } from "@chatbotx.io/business/connect-link"
import { resolveIssuerPolicy } from "@chatbotx.io/business/connect-link/issuer-access"
import { connectLinkBundleService } from "@chatbotx.io/business/connect-link-bundle"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import {
  isActiveConnectionStatus,
  resolveOwnerId,
} from "@chatbotx.io/business/connection"
import {
  ChatbotXException,
  connectionAlreadyConnectedException,
  connectSessionExpiredException,
  notFoundException,
  toPublicErrorMessage,
} from "@chatbotx.io/business/errors"
import {
  isUniqueViolationError,
  toLoggableDatabaseError,
} from "@chatbotx.io/database/client"
import type {
  ConnectSessionOutcome,
  IntegrationType,
} from "@chatbotx.io/database/partials"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import type {
  ConnectionModel,
  ConnectSessionModel,
} from "@chatbotx.io/database/types"
import { encryptUtils } from "@chatbotx.io/encryption"
import type { ConnectionCandidate } from "@chatbotx.io/sdk"
import { ConnectionProviderRejectedError } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { ACTIVE_CONNECT_SESSION_STATUSES } from "@chatbotx.io/utils/connection"
import {
  connectAndPersist,
  encryptedCandidatesSchema,
  resolveAdapter,
  toConnectionProviderError,
} from "./internal"
import { logger } from "./logger"

const isActiveConnectSessionStatus = (
  status: ConnectSessionModel["status"],
): boolean =>
  (ACTIVE_CONNECT_SESSION_STATUSES as readonly string[]).includes(status)

/**
 * Records a session's terminal failure best-effort; a persistence failure here never masks the original error.
 * A connect link is released only when the session really ended (the row `fail` returned is no longer active) or
 * when recording threw, so a status-restricted `fail` that changed nothing never frees a link mid-selection.
 */
export const failSession = async (
  session: Pick<ConnectSessionModel, "id" | "workspaceId" | "provider"> &
    Partial<Pick<ConnectSessionModel, "connectLinkId">>,
  errorCode: Parameters<typeof connectSessionService.fail>[0]["errorCode"],
  statuses?: Parameters<typeof connectSessionService.fail>[0]["statuses"],
): Promise<void> => {
  // Keep the invitation retryable even when recording the failure itself threw.
  let shouldReleaseLink = true
  try {
    const recorded = await connectSessionService.fail({
      id: session.id,
      workspaceId: session.workspaceId,
      errorCode,
      ...(statuses ? { statuses } : {}),
    })
    shouldReleaseLink = !isActiveConnectSessionStatus(recorded.status)
  } catch (err) {
    logger.error(
      { err, sessionId: session.id, provider: session.provider, errorCode },
      "connection OAuth: failed to record terminal connect-session state",
    )
  }
  // A failed or denied attempt keeps a one-off invitation retryable, even when
  // recording the failure itself threw. An attempt of a standing link ends
  // instead (the visitor starts a fresh one), so refusals never fill its cap.
  // Only when the session really ended (or recording threw): a mismatch on a
  // session that already advanced must not end or release the link.
  if (session.connectLinkId && shouldReleaseLink) {
    const linkContext = {
      sessionId: session.id,
      connectLinkId: session.connectLinkId,
    }
    // Each step on its own: a failure of the first must not skip the second.
    try {
      await connectLinkBundleService.finishFailedAttempt({
        linkId: session.connectLinkId,
        sessionId: session.id,
      })
    } catch (err) {
      logger.error(
        { err, ...linkContext },
        "connection OAuth: failed to end connect link attempt after failure",
      )
    }
    try {
      await connectLinkService.releaseSession({
        id: session.connectLinkId,
        sessionId: session.id,
      })
    } catch (err) {
      logger.error(
        { err, ...linkContext },
        "connection OAuth: failed to release connect link after failure",
      )
    }
  }
}

const toFailureOutcome = (input: {
  err: unknown
  provider: IntegrationType
  targetId: string
}): ConnectSessionOutcome => {
  if (
    input.err instanceof ChatbotXException &&
    input.err.code === "channelLimitReached"
  ) {
    return {
      targetId: input.targetId,
      status: "limitReached",
      reason: "workspaceLimit",
    }
  }
  if (
    input.err instanceof ChatbotXException &&
    input.err.code === "connectionAlreadyConnected"
  ) {
    return {
      targetId: input.targetId,
      status: "duplicated",
      reason: "alreadyConnected",
    }
  }
  if (
    input.err instanceof ChatbotXException &&
    input.err.code === "connectLinkUnavailable"
  ) {
    // Revoked, expired or rebound while the visitor was choosing: expected.
    logger.warn(
      { err: input.err, targetId: input.targetId, provider: input.provider },
      "connectTargets: connect link no longer usable",
    )
    return {
      targetId: input.targetId,
      status: "failed",
      reason: "unknown",
      detail: "This connect link is no longer valid.",
    }
  }
  const providerError = toConnectionProviderError(input.err)
  if (providerError instanceof ConnectionProviderRejectedError) {
    logger.warn(
      {
        err: providerError,
        targetId: input.targetId,
        provider: input.provider,
      },
      "connectTargets: candidate connect was rejected by the provider",
    )
    return {
      targetId: input.targetId,
      status: "failed",
      reason: "providerRejected",
      detail: toPublicErrorMessage(providerError, "Connect failed"),
    }
  }
  logger.error(
    { err: input.err, targetId: input.targetId, provider: input.provider },
    "connectTargets: candidate connect failed internally",
  )
  return {
    targetId: input.targetId,
    status: "failed",
    reason: "internalError",
    detail: "Connect failed",
  }
}

/**
 * Connects one already-authorized `ConnectionCandidate` — the per-target
 * unit of work behind `connectTargets`. Mirrors `connectFromCredentials`'s
 * revive-or-insert transaction body via the shared `connectAndPersist`.
 *
 * Scope: a bare connect. Per-provider UI conveniences such as Messenger
 * branding, workspace-logo push, and tag-sync enqueue are not replicated
 * here; they remain owned by their app-layer actions.
 */
const connectCandidate = async (input: {
  adapter: ReturnType<typeof resolveAdapter>
  provider: IntegrationType
  workspaceId: string
  candidate: ConnectionCandidate
  ownerId: string | undefined
  actorUserId?: string | null
  connectLink?: { id: string; sessionId: string }
}): Promise<ConnectionModel> => {
  const { adapter, connectLink } = input
  const { provider } = adapter
  const auth = input.candidate.auth
  const descriptor = provider.describe(auth)
  const extraConfig = provider.candidateToConfig?.(auth) ?? {}

  const existing = await connectionRepository.findByProviderSourceId({
    workspaceId: input.workspaceId,
    provider: input.provider,
    sourceId: descriptor.sourceId,
  })
  if (existing && isActiveConnectionStatus(existing.status)) {
    throw connectionAlreadyConnectedException()
  }

  // Read before the persisting transaction opens, for the issuer recheck in it.
  const linkCommit = connectLink && {
    ...connectLink,
    issuerPolicy: await resolveIssuerPolicy(),
  }

  try {
    return await connectAndPersist({
      adapter,
      provider: input.provider,
      workspaceId: input.workspaceId,
      auth,
      descriptor,
      extraConfig,
      existing,
      ownerId: input.ownerId,
      actorUserId: input.actorUserId,
      missingOwnerError: notFoundException("Workspace owner not found"),
      onPersisted: linkCommit
        ? async (tx, connection, inboxId) => {
            await connectLinkBundleService.completeConnect({
              linkId: linkCommit.id,
              sessionId: linkCommit.sessionId,
              resultConnectionId: connection.id,
              resultInboxId: inboxId ?? connection.inboxId ?? null,
              resultExternalAccountId: descriptor.sourceId,
              tx,
              issuerPolicy: linkCommit.issuerPolicy,
            })
          }
        : undefined,
    })
  } catch (err) {
    // `upsertConnectionRow` already converts its own `Connection` unique
    // violation into `connectionAlreadyConnectedException`. Any raw unique
    // violation reaching here comes from the satellite/Inbox insert inside
    // `saveOrInsertSatellite` (e.g. a page/account already bound to another
    // row) and must report the same "duplicated" outcome instead of falling
    // through `toFailureOutcome` to a generic internal error.
    if (isUniqueViolationError(err)) {
      // Never log `err` itself: a query error repeats the bound values, and the
      // satellite insert binds the auth (access token, app secret).
      logger.warn(
        {
          err: toLoggableDatabaseError(err),
          provider: input.provider,
          workspaceId: input.workspaceId,
        },
        "connectTargets: unique violation reported as already connected",
      )
      throw connectionAlreadyConnectedException()
    }
    throw err
  }
}

/**
 * Releases this attempt's target lease once its connect settles, success or
 * failure. After a success the committed active Connection is what rejects a
 * repeat attempt (`duplicated`), so holding the lease to its expiry would only
 * block a reconnect of that target after the Connection is deleted. Best-effort:
 * a release failure never masks the connect outcome — the lease still expires.
 */
const releaseTargetClaim = async (input: {
  session: Pick<ConnectSessionModel, "id" | "workspaceId" | "provider">
  targetId: string
  claimToken: string
}): Promise<void> => {
  try {
    await connectSessionService.releaseTarget({
      id: input.session.id,
      workspaceId: input.session.workspaceId,
      targetId: input.targetId,
      ownerToken: input.claimToken,
    })
  } catch (err) {
    logger.error(
      { err, targetId: input.targetId, provider: input.session.provider },
      "connectTargets: failed to release a target claim after a connect attempt",
    )
  }
}

/**
 * Finishes an `awaiting_selection` connect session by leasing each requested
 * target for the duration of its connect attempt. A failed lease first checks
 * whether another request committed an active Connection; otherwise it reports
 * the in-progress attempt without persisting a retryable outcome, so the
 * current owner can finish normally.
 */
export const connectTargets = async (input: {
  sessionId: string
  workspaceId: string
  targetIds: string[]
  actorUserId?: string | null
  /**
   * Do not record a `duplicated` outcome, which would complete the session: the
   * caller ends it. For a provider with no picker, where "already connected"
   * is the failure to report.
   */
  keepsDuplicateOpen?: boolean
  /** Lets the caller tell its own claims from another request's afterwards. */
  claimToken?: string
}): Promise<{
  session: ConnectSessionModel
  connections: ConnectionModel[]
  outcomes: ConnectSessionOutcome[]
}> => {
  const session = await connectSessionService.findByIdForWorkspace({
    id: input.sessionId,
    workspaceId: input.workspaceId,
  })
  if (!session) {
    throw notFoundException("Connect session not found")
  }
  if (session.status !== "awaiting_selection" || !session.encryptedAuth) {
    throw connectSessionExpiredException(
      "This connect session is not awaiting target selection.",
    )
  }

  // One invitation authorizes exactly one external account.
  if (session.connectLinkId) {
    if (input.targetIds.length !== 1) {
      throw new ChatbotXException(
        "A connect link authorizes exactly one account.",
        "validation",
        400,
      )
    }
    await connectLinkService.assertBoundToSession({
      id: session.connectLinkId,
      sessionId: session.id,
    })
  }

  const candidates = await encryptUtils.decryptObject(
    session.encryptedAuth,
    encryptedCandidatesSchema,
    `connect-session:${session.id}`,
  )
  const candidateBySourceId = new Map(
    candidates.map((candidate) => [candidate.sourceId, candidate]),
  )
  const targetById = new Map(
    session.targets.map((target) => [target.id, target]),
  )

  const outcomes: ConnectSessionOutcome[] = []
  const connections: ConnectionModel[] = []
  let updatedSession = session
  let flowError: unknown
  let flowFailed = false
  const adapter = resolveAdapter(session.provider)
  const ownerId = await resolveOwnerId({
    kind: adapter.provider.kind,
    workspaceId: input.workspaceId,
  })

  try {
    for (const targetId of input.targetIds) {
      const target = targetById.get(targetId)
      if (!target) {
        outcomes.push({ targetId, status: "failed", reason: "unknown" })
        continue
      }
      if (!target.selectable) {
        outcomes.push(
          target.alreadyConnected
            ? { targetId, status: "duplicated", reason: "alreadyConnected" }
            : { targetId, status: "failed", reason: "notSelectable" },
        )
        continue
      }
      const candidate = candidateBySourceId.get(targetId)
      if (!candidate) {
        outcomes.push({ targetId, status: "failed", reason: "unknown" })
        continue
      }

      const claimToken = input.claimToken ?? createId()
      const claimed = await connectSessionService.claimTarget({
        id: session.id,
        workspaceId: session.workspaceId,
        targetId,
        ownerToken: claimToken,
      })
      if (!claimed) {
        const existing = await connectionRepository.findByProviderSourceId({
          workspaceId: input.workspaceId,
          provider: session.provider,
          sourceId: candidate.sourceId,
        })
        if (existing && isActiveConnectionStatus(existing.status)) {
          outcomes.push({
            targetId,
            status: "duplicated",
            reason: "alreadyConnected",
          })
          continue
        }
        outcomes.push({ targetId, status: "failed", reason: "inProgress" })
        continue
      }

      try {
        const connection = await connectCandidate({
          adapter,
          provider: session.provider,
          workspaceId: input.workspaceId,
          candidate,
          ownerId,
          actorUserId: input.actorUserId,
          connectLink: session.connectLinkId
            ? { id: session.connectLinkId, sessionId: session.id }
            : undefined,
        })
        connections.push(connection)
        outcomes.push(
          connection.status === "degraded"
            ? {
                targetId,
                status: "connected",
                connectionId: connection.id,
                detail:
                  'Connected, but the provider webhook subscription failed — the matching entry in `connections[]` shows `status: "degraded"`; retry from the connection\'s settings.',
              }
            : { targetId, status: "connected", connectionId: connection.id },
        )
      } catch (err) {
        outcomes.push(
          toFailureOutcome({
            err,
            provider: session.provider,
            targetId,
          }),
        )
      } finally {
        await releaseTargetClaim({ session, targetId, claimToken })
      }
    }
  } catch (err) {
    flowError = err
    flowFailed = true
  }

  const connectionIds = connections.map((connection) => connection.id)
  const durableOutcomes = outcomes.filter(
    (outcome) =>
      outcome.reason !== "inProgress" &&
      !(input.keepsDuplicateOpen && outcome.status === "duplicated"),
  )
  try {
    updatedSession = await connectSessionService.recordResults({
      id: session.id,
      workspaceId: session.workspaceId,
      results: durableOutcomes,
      resultConnectionIds: connectionIds,
    })
  } catch (err) {
    logger.error(
      { err, sessionId: session.id, connectionIds },
      "connectTargets: failed to record collected results",
    )
    // The connections are already committed: report their real outcomes
    // instead of failing a connect that succeeded. The session row keeps the
    // stale state, which the logged error above lets operators reconcile.
  }
  if (flowFailed) {
    throw flowError
  }

  return { session: updatedSession, connections, outcomes }
}
