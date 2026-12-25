import { ORPCError } from "@orpc/server"
import type { BaseContext } from "@/middlewares/context"
import type { ConnectFlowActor } from "./connect-flow"

type ActorContext = Pick<
  BaseContext,
  "apiToken" | "user" | "accountToken" | "oauthPrincipal"
>

/**
 * The person a call acts as, for the credentials that carry one (an account
 * token, MCP OAuth, mobile). A workspace API token carries none: it has no
 * creator, and any super admin may mint one, so it never stands for the owner.
 */
export const resolveActingUserId = (
  context: Pick<ActorContext, "user" | "accountToken" | "oauthPrincipal">,
): string | undefined =>
  context.accountToken?.userId ??
  context.user?.id ??
  context.oauthPrincipal?.subject

/**
 * Who a `ConnectSession` runs as. Only a workspace API token has a
 * `WorkspaceApiToken` row to point `actorTokenId` at; every other credential
 * (account token, MCP OAuth, mobile) has a synthetic id that would fail the
 * column's FK, so those record the real user instead.
 */
export const resolveConnectActor = (
  context: ActorContext,
): ConnectFlowActor => {
  const { apiToken } = context
  if (apiToken?.kind === "workspace") {
    return { actorTokenId: apiToken.id }
  }
  const userId = resolveActingUserId(context)
  if (!userId) {
    throw new ORPCError("FORBIDDEN", {
      message: "This credential has no user to connect as",
    })
  }
  return { actorUserId: userId }
}
