import { connectSessionService } from "@chatbotx.io/business/connect-session"
import { isActiveConnectionStatus } from "@chatbotx.io/business/connection"
import type {
  ConnectSessionErrorCode,
  ConnectSessionOutcome,
} from "@chatbotx.io/database/partials"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import type { ConnectSessionModel } from "@chatbotx.io/database/types"
import { encryptUtils } from "@chatbotx.io/encryption"
import { createId } from "@chatbotx.io/utils"
import type { ConnectErrorQueryCode } from "@chatbotx.io/utils/connection"
import { connectTargets, failSession } from "./connect-targets"
import {
  hasSessionEndedEarly,
  isConnectOver,
  releaseFailedConnect,
} from "./failed-connect-release"
import { encryptedCandidatesSchema } from "./internal"
import { logger } from "./logger"

type SingleAccountConnect = {
  connected: boolean
  errorCode?: ConnectErrorQueryCode
}

type AuthorizedSession = ConnectSessionModel & {
  encryptedAuth: NonNullable<ConnectSessionModel["encryptedAuth"]>
}

/**
 * Drops the install behind a session's single candidate after a failed connect.
 * Best effort, like `releaseFailedConnect`: it never throws.
 */
const releaseCandidate = async (
  session: AuthorizedSession,
  ownClaimToken: string,
): Promise<void> => {
  try {
    const [candidate] = await encryptUtils.decryptObject(
      session.encryptedAuth,
      encryptedCandidatesSchema,
      `connect-session:${session.id}`,
    )
    if (candidate) {
      await releaseFailedConnect({
        session,
        auth: candidate.auth,
        ownClaimToken,
      })
    }
  } catch (err) {
    logger.warn(
      { err, sessionId: session.id, provider: session.provider },
      "connection OAuth: failed to read the candidate of a failed connect",
    )
  }
}

/** A connect that lost to another request which connected this very account. */
const isConnectedDuringSession = async (
  session: ConnectSessionModel,
  sourceId: string,
): Promise<boolean> => {
  const own = await connectionRepository.findByProviderSourceId({
    workspaceId: session.workspaceId,
    provider: session.provider,
    sourceId,
  })
  return Boolean(
    own &&
      isActiveConnectionStatus(own.status) &&
      own.connectedAt &&
      own.connectedAt >= session.createdAt,
  )
}

const outcomeErrorCode = (
  outcome: ConnectSessionOutcome | undefined,
): ConnectSessionErrorCode => {
  if (outcome?.status === "duplicated") {
    return "already_connected"
  }
  if (outcome?.status === "limitReached") {
    return "quota_exceeded"
  }
  return outcome?.reason === "providerRejected"
    ? "provider_error"
    : "internal_error"
}

/**
 * Finishes an authorized session of an `autoConnectSingle` provider: connects
 * its one account, or ends the session. There is no picker to retry from, so a
 * failed connect is terminal here, and the returned code is the only thing that
 * tells the return page why. `connected` is true only when this request is the
 * one that connected the account (or whose reconnect completed): no code and
 * not `connected` means there is nothing to say, such as another request
 * holding the claim.
 */
export const connectSingleAccount = async (
  session: ConnectSessionModel,
): Promise<SingleAccountConnect> => {
  const [target, ...others] = session.targets
  if (
    session.status !== "awaiting_selection" ||
    !session.encryptedAuth ||
    !target ||
    others.length > 0
  ) {
    // A reconnect is already completed by the time it gets here.
    return {
      connected:
        session.purpose === "reconnect" && session.status === "completed",
    }
  }
  const scope = { id: session.id, workspaceId: session.workspaceId }

  if (!target.selectable) {
    if (await isConnectedDuringSession(session, target.id)) {
      await connectSessionService.completeSelection(scope)
      return { connected: false }
    }
    // The install belongs to the workspace that holds the account: keep it.
    await failSession(session, "already_connected")
    return {
      connected: false,
      errorCode:
        target.alreadyConnected === "other_workspace"
          ? "account_in_use"
          : "already_connected",
    }
  }

  // Kept aside: failing the session clears it.
  const authorized = { ...session, encryptedAuth: session.encryptedAuth }
  const claimToken = createId()
  let outcome: ConnectSessionOutcome | undefined
  try {
    const result = await connectTargets({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      targetIds: [target.id],
      actorUserId: session.actorUserId,
      keepsDuplicateOpen: true,
      claimToken,
    })
    outcome = result.outcomes[0]
  } catch (err) {
    if (await isConnectOver(session, err)) {
      await releaseCandidate(authorized, claimToken)
    }
    throw err
  }

  if (outcome?.status === "connected") {
    return { connected: true }
  }
  if (outcome?.reason === "inProgress") {
    // A session that has just ended refuses the claim too.
    if (!(await hasSessionEndedEarly(session))) {
      return { connected: false }
    }
    await releaseCandidate(authorized, claimToken)
    return { connected: false, errorCode: "expired" }
  }
  if (
    outcome?.status === "duplicated" &&
    (await isConnectedDuringSession(session, target.id))
  ) {
    await connectSessionService.completeSelection(scope)
    return { connected: false }
  }
  const errorCode = outcomeErrorCode(outcome)
  await failSession(session, errorCode)
  await releaseCandidate(authorized, claimToken)
  return { connected: false, errorCode }
}
