import { connectSessionService } from "@chatbotx.io/business/connect-session"
import { CONNECTION_REGISTRY } from "@chatbotx.io/connections"
import type { ConnectSessionModel } from "@chatbotx.io/database/types"
import type { ConnectErrorQueryCode } from "@chatbotx.io/utils/connection"
import { logger } from "@/lib/log"

/**
 * Whether the session's provider connects its one account in the callback
 * itself (`autoConnectSingle`). The page it returns to does not read the
 * session, so `connect_error` must carry every failure.
 */
export const connectsSingleAccount = (
  session: Pick<ConnectSessionModel, "provider">,
): boolean =>
  CONNECTION_REGISTRY[session.provider]?.provider.autoConnectSingle === true

/**
 * Why a session that stopped accepting this callback has ended. Read again,
 * because it can end while the callback runs. `undefined` when it completed or
 * another request is still working on it: there is no failure to report.
 */
export const endedSessionErrorCode = async (
  session: ConnectSessionModel,
): Promise<ConnectErrorQueryCode | undefined> => {
  if (!connectsSingleAccount(session)) {
    return
  }
  const { status, errorCode } = await readLatest(session)
  if (status === "expired" || status === "cancelled") {
    return "expired"
  }
  return status === "failed" ? (errorCode ?? "internal_error") : undefined
}

const readLatest = async (
  session: ConnectSessionModel,
): Promise<ConnectSessionModel> => {
  try {
    const latest = await connectSessionService.findByIdForWorkspace({
      id: session.id,
      workspaceId: session.workspaceId,
    })
    return latest ?? session
  } catch (err) {
    // A failed read must not end a session another request may be finishing.
    logger.warn(
      { err, sessionId: session.id, provider: session.provider },
      "connect session could not be read again",
    )
    return session
  }
}

/** The provider refused the sign-in without a reason we know by name. */
export const unnamedRejectionErrorCode = (
  session: Pick<ConnectSessionModel, "provider">,
): ConnectErrorQueryCode | undefined =>
  connectsSingleAccount(session) ? "exchange_failed" : undefined
