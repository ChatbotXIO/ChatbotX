import { connectLinkService } from "@chatbotx.io/business/connect-link"
import { ORPCError } from "@orpc/server"
import { assertTokenScopeForProvider } from "@/features/connections/lib/connection-scope"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnCreatingConnectLink,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { issueConnectLink } from "../lib/issue-connect-link"
import { toConnectLinkResource } from "../lib/to-resource"
import {
  createConnectLinkRequest,
  getConnectLinkRequest,
  listConnectLinksRequest,
} from "../schema/request"
import {
  connectLinkListResource,
  connectLinkResource,
  createdConnectLinkResource,
} from "../schema/resource"

const SYNTHETIC_ACCOUNT_CREDENTIAL_PREFIX = "account:"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope([
  "channels",
  "integrations",
])

const NUMERIC_ID = /^\d{1,20}$/

/**
 * Attribution columns for the calling credential: a workspace API token (a
 * numeric row id, FK-safe), an account token (synthetic id, user recorded), or
 * a user-bound credential such as MCP OAuth or mobile (user recorded).
 */
const resolveIssuer = (context: {
  apiToken: { id: string }
  user?: { id: string }
}) => {
  if (context.apiToken.id.startsWith(SYNTHETIC_ACCOUNT_CREDENTIAL_PREFIX)) {
    return {
      issuerUserId: context.user?.id ?? null,
      issuerTokenId: null,
      issuerCredentialId: context.apiToken.id,
    }
  }
  if (NUMERIC_ID.test(context.apiToken.id)) {
    return {
      issuerUserId: null,
      issuerTokenId: context.apiToken.id,
      issuerCredentialId: null,
    }
  }
  return {
    issuerUserId: context.user?.id ?? null,
    issuerTokenId: null,
    issuerCredentialId: context.apiToken.id,
  }
}

export const connectLinksPublicRouter = {
  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/connect-links",
      successStatus: 201,
      summary: "Create connect link",
      description:
        "Mints a shareable, login-free link that lets the owner of a social account authorize it into this workspace (or re-authorize an existing connection with `reconnectConnectionId`). One link authorizes one provider and one external account; create a separate link per provider. The `url` and `callbackSecret` are returned once — send `url` to the account owner, then poll `connectLinks.get` until `status` is `connected` (the result carries `connectionId`, `inboxId` and `externalAccountId`), or pass `callbackUrl` to be notified. Links last 7 days by default, 30 at most. Call `connectionProviders.list` first to see which OAuth providers this workspace can connect.",
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
        visibility: "hidden",
      }),
    })
    .input(createConnectLinkRequest)
    .output(createdConnectLinkResource)
    .errors(possibleErrorsOnCreatingConnectLink)
    .handler(async ({ context, input }) => {
      assertTokenScopeForProvider(context.apiToken.scopes, input.provider)
      return await issueConnectLink({
        workspace: context.workspace,
        provider: input.provider,
        reconnectConnectionId: input.reconnectConnectionId,
        expiresInDays: input.expiresInDays,
        callbackUrl: input.callbackUrl,
        issuer: resolveIssuer(context),
      })
    }),

  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/connect-links",
      summary: "List connect links",
      description:
        "Connect links issued in this workspace, newest first, keyset-paged with `cursor`/`nextCursor`. The link URL is never returned again after creation.",
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "hidden",
      }),
    })
    .input(listConnectLinksRequest)
    .output(connectLinkListResource)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const page = await connectLinkService.listForWorkspace({
        workspaceId: context.workspace.id,
        before: input.cursor,
        limit: input.limit,
      })
      return {
        data: page.data
          .filter((link) => {
            try {
              assertTokenScopeForProvider(
                context.apiToken.scopes,
                link.provider,
              )
              return true
            } catch (err) {
              if (err instanceof ORPCError && err.code === "FORBIDDEN") {
                return false
              }
              throw err
            }
          })
          .map(toConnectLinkResource),
        nextCursor: page.nextCursor,
      }
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/connect-links/{id}",
      summary: "Get connect link",
      description:
        "Poll this to follow a link: `pending` -> `in_progress` -> `connected`, or `expired`/`revoked`. Once `connected`, `connectionId`, `inboxId` and `externalAccountId` identify the result.",
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "hidden",
      }),
    })
    .input(getConnectLinkRequest)
    .output(connectLinkResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const link = await connectLinkService.requireForWorkspace({
        id: input.id,
        workspaceId: context.workspace.id,
      })
      assertTokenScopeForProvider(context.apiToken.scopes, link.provider)
      return toConnectLinkResource(link)
    }),

  revoke: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/connect-links/{id}",
      summary: "Revoke connect link",
      description:
        "Invalidates a link immediately, including one whose authorization is in progress. A connected link keeps its result and cannot be revoked.",
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
        visibility: "hidden",
      }),
    })
    .input(getConnectLinkRequest)
    .output(connectLinkResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const existing = await connectLinkService.requireForWorkspace({
        id: input.id,
        workspaceId: context.workspace.id,
      })
      assertTokenScopeForProvider(context.apiToken.scopes, existing.provider)
      const link = await connectLinkService.revoke({
        id: input.id,
        workspaceId: context.workspace.id,
      })
      return toConnectLinkResource(link)
    }),
}
