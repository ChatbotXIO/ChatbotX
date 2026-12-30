import { connectSessionService } from "@chatbotx.io/business/connect-session"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { ConnectSessionModel } from "@chatbotx.io/database/types"
import type { AuthValue } from "@chatbotx.io/sdk"
import { connectFailureCauseOf } from "@chatbotx.io/utils/connection"
import { resolveAdapter } from "./internal"
import { logger } from "./logger"

type ReleasableSession = Pick<
  ConnectSessionModel,
  "id" | "provider" | "workspaceId"
>

export const isSessionExpiredError = (err: unknown): boolean =>
  err instanceof ChatbotXException && err.code === "connectSessionExpired"

/**
 * Whether another request is still connecting the session's account. A request
 * that has finished passes its own claim token: a claim cannot be given up once
 * the session has ended, so it would otherwise count as someone else's.
 */
const hasLiveClaim = (
  session: Pick<ConnectSessionModel, "targetClaims">,
  ownClaimToken?: string,
): boolean =>
  Object.values(session.targetClaims).some(
    (claim) =>
      claim.ownerToken !== ownClaimToken &&
      Date.parse(claim.expiresAt) > Date.now(),
  )

/**
 * Whether the session was cancelled or expired with no request still connecting
 * its account. `connectSessionExpired` alone does not say: it is also thrown
 * when a repeated callback finds the session completed or still in use.
 */
export const hasSessionEndedEarly = async (
  session: Pick<ConnectSessionModel, "id" | "workspaceId">,
): Promise<boolean> => {
  try {
    const current = await connectSessionService.findByIdForWorkspace({
      id: session.id,
      workspaceId: session.workspaceId,
    })
    if (!current) {
      return false
    }
    const hasRunOut =
      current.status === "expired" ||
      // How a result that came too late to be saved is stored.
      (current.status === "failed" && current.errorCode === "expired")
    return (
      (hasRunOut || current.status === "cancelled") && !hasLiveClaim(current)
    )
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id },
      "connection OAuth: failed to re-read a connect session",
    )
    return false
  }
}

/** Whether `err` ended the attempt for good, so its install has no use left. */
export const isConnectOver = async (
  session: ReleasableSession,
  err: unknown,
): Promise<boolean> => {
  if (!resolveAdapter(session.provider).releaseFailedConnect) {
    return false
  }
  if (isSessionExpiredError(err)) {
    return await hasSessionEndedEarly(session)
  }
  const isRetryable =
    err instanceof ChatbotXException &&
    err.code === "connectionProviderUnavailable"
  // An account another workspace holds keeps its install.
  return !isRetryable && connectFailureCauseOf(err) !== "account_in_use"
}

/** Ends the session if it is still open and reads it; `undefined` when it is gone. */
const endSession = async (
  session: ReleasableSession,
): Promise<ConnectSessionModel | undefined> => {
  try {
    return await connectSessionService.fail({
      id: session.id,
      workspaceId: session.workspaceId,
      errorCode: "internal_error",
    })
  } catch (err) {
    if (err instanceof ChatbotXException && err.code === "notFound") {
      return
    }
    throw err
  }
}

/**
 * Undoes what a sign-in left at the provider when it connected nothing (see
 * `ConnectionAdapter.releaseFailedConnect`). Best effort: it never throws, so
 * it cannot mask the failure being reported. Call it only once the attempt is
 * over (see `isConnectOver`) and its transaction has settled, so the adapter
 * reads what was really committed.
 *
 * A repeated callback may be connecting the same account right now. So the
 * session is ended first, which refuses any new claim (a session that has
 * already ended keeps its code), and nothing is released while another
 * request's claim is live or when the session could not be ended and read. A
 * session that is gone was deleted with the connection it was reconnecting, and
 * accepts no claim either.
 */
export const releaseFailedConnect = async (input: {
  session: ReleasableSession
  auth: AuthValue
  ownClaimToken?: string
}): Promise<void> => {
  const { session, auth, ownClaimToken } = input
  const adapter = resolveAdapter(session.provider)
  if (!adapter.releaseFailedConnect) {
    return
  }
  try {
    const ended = await endSession(session)
    if (ended && hasLiveClaim(ended, ownClaimToken)) {
      return
    }
    const { sourceId } = adapter.provider.describe(auth)
    await adapter.releaseFailedConnect({ auth, sourceId })
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id, provider: session.provider },
      "connection OAuth: failed to release an unfinished connect",
    )
  }
}
