import {
  type ConnectSessionActor,
  connectSessionService,
} from "@chatbotx.io/business/connect-session"
import { SYSTEM_USER_SESSION_CONTEXT } from "@chatbotx.io/database/partials"
import type { ConnectSessionModel } from "@chatbotx.io/database/types"
import type { ConnectionCandidate } from "@chatbotx.io/sdk"
import { actorRefOf, attachCandidates } from "./connect-session-flow"

/**
 * Messenger connect session for a credential the user pasted instead of an
 * OAuth round trip (a Meta System User token): the provider already listed the accounts,
 * so the session is created and its candidates attached in one step, landing
 * on `awaiting_selection` for the usual picker and `connectTargets`.
 *
 * The pasted credential is deliberately not backed up to
 * `User.connectionAuthorizations`; only the per-account auth inside each
 * candidate is stored, as it is for OAuth connects.
 */
export const startSystemUserSession = async (
  input: {
    workspaceId: string
    platformOwnerId: string
    candidates: ConnectionCandidate[]
  } & ConnectSessionActor,
): Promise<ConnectSessionModel> => {
  const { session } = await connectSessionService.create({
    workspaceId: input.workspaceId,
    provider: "messenger",
    purpose: "connect",
    platformOwnerId: input.platformOwnerId,
    requestContext: SYSTEM_USER_SESSION_CONTEXT,
    // No OAuth round trip: the session is handed candidates directly.
    bindToBrowser: false,
    ...actorRefOf(input),
  })
  return await attachCandidates(session, input.candidates)
}
