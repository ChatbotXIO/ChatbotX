import {
  type AccountApiTokenScope,
  accountApiTokenScopes,
  type WorkspaceApiTokenPermission,
  workspaceApiTokenScopes,
} from "@chatbotx.io/database/partials"
import { z } from "zod"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import { isClaudeConnectorAudience } from "@/lib/workspace/delete-operations"
import type {
  RequestApiToken,
  RequestOAuthPrincipal,
} from "@/middlewares/context"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

// Same scope and rationale as `capabilities.get`
// (`features/capabilities/api/public.ts`): endpoint discovery, not a
// resource read, so it reuses the most common scope rather than adding a
// 13th one just for this. `alwaysVisible` exempts it from scope-based
// `tools/list` filtering — a token missing `contacts` still sees this
// tool, whose whole job is telling it exactly that.
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope([
  "contacts",
  // An account token limited to connect links acts with these two scopes and
  // still needs to introspect itself.
  "channels",
  "integrations",
])

const tokenPublicResponse = z.object({
  workspaceId: z.string(),
  permission: z.enum(["read_only", "full"]),
  canDelete: z
    .boolean()
    .describe(
      "Whether this credential may run delete operations. False for a read-only token, and for a Claude connector OAuth token while a workspace admin has deletes turned off.",
    ),
  scopes: z
    .array(workspaceApiTokenScopes)
    .nullable()
    .describe("null means unrestricted — every scope."),
  principal: z
    .discriminatedUnion("credentialType", [
      z.object({
        credentialType: z.literal("oauth"),
        audience: z.string(),
        clientId: z.string(),
        issuer: z.string(),
        subject: z.string(),
      }),
      z.object({ credentialType: z.literal("workspace_token") }),
      z.object({ credentialType: z.literal("mobile") }),
      z.object({
        credentialType: z.literal("account_token"),
        accountScopes: z
          .array(accountApiTokenScopes)
          .describe("Grants of the account token behind this call."),
      }),
    ])
    .describe(
      "Verified identity of the caller. MCP connector transports use it to bind a session to one identity.",
    ),
})

type PrincipalContext = {
  oauthPrincipal?: RequestOAuthPrincipal
  accountToken?: { scopes: AccountApiTokenScope[] }
  mobileDeviceId?: string
}

/** Who is calling, in the order the auth stack resolves them. */
const resolvePrincipal = (context: PrincipalContext) => {
  if (context.oauthPrincipal) {
    return { credentialType: "oauth" as const, ...context.oauthPrincipal }
  }
  if (context.accountToken) {
    return {
      credentialType: "account_token" as const,
      accountScopes: context.accountToken.scopes,
    }
  }
  return {
    credentialType: context.mobileDeviceId
      ? ("mobile" as const)
      : ("workspace_token" as const),
  }
}

const canCredentialDelete = (
  apiToken: RequestApiToken,
  context: PrincipalContext & {
    workspace: { mcpConnectorDeletesAllowed?: boolean }
  },
) => {
  if (apiToken.permission === "read_only") {
    return false
  }
  if (
    context.oauthPrincipal &&
    isClaudeConnectorAudience(context.oauthPrincipal.audience)
  ) {
    return context.workspace.mcpConnectorDeletesAllowed === true
  }
  return true
}

export const tokenPublicRouter = {
  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/token",
      summary: "Get calling token workspace id, permission, and scopes",
      description:
        "Reports the calling token's workspace id, permission, and scopes, including whether `scopes: null` grants unrestricted access. Call `capabilities.get` to discover useful resources before using the token with another operation.",
      tags: ["Capabilities"],
      spec: mcpSpec({
        alwaysVisible: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "default",
      }),
    })
    .input(z.object({}))
    .output(tokenPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context }) => {
      // `apiToken` is always set here in practice — this route is built
      // from `workspaceTokenAuthAPIForScope`, which always chains
      // `workspaceTokenAuthMidddleware` first (see the identical note on
      // `requireTokenScope` in `@/orpc`).
      const apiToken = context.apiToken as RequestApiToken
      return {
        workspaceId: context.workspace.id,
        permission: apiToken.permission as WorkspaceApiTokenPermission,
        canDelete: canCredentialDelete(apiToken, context),
        scopes: apiToken.scopes,
        principal: resolvePrincipal(context),
      }
    }),
}
