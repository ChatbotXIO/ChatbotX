import { ORPCError } from "@orpc/server"
import type { BaseContext } from "@/middlewares/context"
import type { ConnectFlowActor } from "./connect-flow"

/**
 * Who a `ConnectSession` runs as. Only a workspace API token has a
 * `WorkspaceApiToken` row to point `actorTokenId` at; every other credential
 * (account token, MCP OAuth, mobile) has a synthetic id that would fail the
 * column's FK, so those record the real user instead.
 */
export const resolveConnectActor = (
  context: Pick<
    BaseContext,
    "apiToken" | "user" | "accountToken" | "oauthPrincipal"
  >,
): ConnectFlowActor => {
  const { apiToken } = context
  if (apiToken?.kind === "workspace") {
    return { actorTokenId: apiToken.id }
  }
  const userId =
    context.accountToken?.userId ??
    context.user?.id ??
    context.oauthPrincipal?.subject
  if (!userId) {
    throw new ORPCError("FORBIDDEN", {
      message: "This credential has no user to connect as",
    })
  }
  return { actorUserId: userId }
}
