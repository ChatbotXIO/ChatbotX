import "server-only"
import { workspaceService } from "@chatbotx.io/business"
import type {
  AccountApiTokenScope,
  WorkspaceApiTokenScope,
} from "@chatbotx.io/database/partials"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import type { HTTPMethod } from "@orpc/server"
import { ORPCError } from "@orpc/server"
import { isValidWorkspaceId } from "@/lib/mobile-auth/resolve-mobile-principal"
import {
  isWorkspaceVisibleOnHost,
  resolveRequestTenantId,
} from "@/lib/tenant/request-tenant"
import type { RequestApiToken } from "@/middlewares/context"
import {
  type AccountPrincipal,
  accountCredentialId,
} from "./account-token-credential"

/**
 * Workspace-token scopes an account token acts with inside one workspace.
 * `workspace_data` is the explicit grant for everything (null = unrestricted
 * for the workspace-token scope axis, still bounded by `permission`);
 * otherwise only the connect surface.
 */
const CONNECT_WORKSPACE_SCOPES: WorkspaceApiTokenScope[] = [
  "channels",
  "integrations",
]

/** Link endpoints `connect_links` reaches for every method. */
const CONNECT_LINK_PATH_PREFIXES = [
  "/v1/connect-links",
  "/v1/connect-link-bundles",
] as const

const CONNECT_PATH_PREFIXES = [
  ...CONNECT_LINK_PATH_PREFIXES,
  "/v1/connections",
  "/v1/connection-providers",
  "/v1/connect-sessions",
  "/v1/token",
] as const

const SAFE_METHODS = new Set<HTTPMethod>(["GET", "HEAD"])

/**
 * `connect_links` alone reaches the link endpoints, plus read access to
 * connections/providers/sessions (to pick a reconnect target and follow a
 * link). Writing a connection or session directly needs `workspace_data`.
 */
export const isConnectLinksRoute = (
  method: HTTPMethod | undefined,
  path: string | undefined,
): boolean => {
  if (!path) {
    return false
  }
  const onPrefix = (prefix: string) =>
    path === prefix || path.startsWith(`${prefix}/`)
  if (CONNECT_LINK_PATH_PREFIXES.some(onPrefix)) {
    return true
  }
  return (
    CONNECT_PATH_PREFIXES.some(onPrefix) && SAFE_METHODS.has(method ?? "POST")
  )
}

export const hasAccountScope = (
  scopes: readonly AccountApiTokenScope[],
  scope: AccountApiTokenScope,
): boolean => scopes.includes(scope)

export type AccountWorkspacePrincipal = AccountPrincipal & {
  workspace: WorkspaceModel
  apiToken: RequestApiToken
  /** Stable per (token, workspace) so idempotency keys never cross clients. */
  credentialId: string
}

/**
 * The fourth auth branch of `workspaceTokenAuthMidddleware`: an account token
 * acting inside ONE workspace it owns. Fails closed — missing/invalid
 * `x-workspace-id`, a workspace the user does not own, one hidden on this
 * host's tenant, or a route outside the token's grants are all refused before
 * any workspace data is read.
 */
export const resolveAccountWorkspacePrincipal = async (props: {
  principal: AccountPrincipal
  requestedWorkspaceId: string | undefined
  method: HTTPMethod | undefined
  path: string | undefined
}): Promise<AccountWorkspacePrincipal> => {
  const { principal, requestedWorkspaceId } = props
  const { accountToken, user } = principal
  if (!(requestedWorkspaceId && isValidWorkspaceId(requestedWorkspaceId))) {
    throw new ORPCError("WORKSPACE_SELECTION_REQUIRED", {
      status: 400,
      message:
        "A numeric x-workspace-id header is required for an account API token",
    })
  }

  const hasData = hasAccountScope(accountToken.scopes, "workspace_data")
  const hasConnect = hasAccountScope(accountToken.scopes, "connect_links")
  const routeAllowed =
    hasData || (hasConnect && isConnectLinksRoute(props.method, props.path))
  if (!routeAllowed) {
    throw new ORPCError("FORBIDDEN", {
      message: "Token is not authorized for this operation",
    })
  }

  const workspace = await workspaceService.find({
    where: { id: requestedWorkspaceId },
  })
  // Ownership, not membership: an agency token never reaches a workspace
  // it was merely invited to. Same answer for "missing" and "not yours".
  if (!workspace || workspace.ownerId !== user.id) {
    throw new ORPCError("FORBIDDEN", {
      message: "Account has no access to this workspace",
    })
  }
  if (
    !isWorkspaceVisibleOnHost(
      workspace.tenantId,
      await resolveRequestTenantId(),
    )
  ) {
    throw new ORPCError("FORBIDDEN", {
      message: "Account has no access to this workspace",
    })
  }

  const credentialId = `${accountCredentialId(accountToken.id)}:ws:${workspace.id}`
  return {
    ...principal,
    workspace,
    credentialId,
    apiToken: {
      id: accountCredentialId(accountToken.id),
      workspaceId: workspace.id,
      permission: accountToken.permission,
      scopes: hasData ? null : CONNECT_WORKSPACE_SCOPES,
      isDefault: false,
      kind: "account",
    },
  }
}
