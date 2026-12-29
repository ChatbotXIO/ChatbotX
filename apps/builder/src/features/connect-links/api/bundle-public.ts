import { connectLinkBundleService } from "@chatbotx.io/business/connect-link-bundle"
import { connectLinkNoChannelAvailableException } from "@chatbotx.io/business/errors"
import type {
  IntegrationType,
  WorkspaceApiTokenScope,
} from "@chatbotx.io/database/partials"
import { tokenScopeAllowsProvider } from "@/features/connections/lib/connection-scope"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnCreatingConnectLinkBundle,
  possibleErrorsOnEditingConnectLinkBundle,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnRevokingConnectLinkBundle,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { resolveBundleShareUrl } from "../lib/bundle-share-url"
import {
  assertTokenScopeForProviders,
  providersAllowedByScopes,
} from "../lib/bundle-token-scope"
import { resolveConnectableLinkProviders } from "../lib/connectable-link-providers"
import { resolveIssuer } from "../lib/resolve-issuer"
import {
  toConnectLinkBundleAccountResource,
  toConnectLinkBundleDetail,
  toConnectLinkBundleResource,
} from "../lib/to-bundle-resource"
import {
  createConnectLinkBundleRequest,
  getConnectLinkBundleRequest,
  listConnectLinkBundleAccountsRequest,
  listConnectLinkBundlesRequest,
  rotateConnectLinkBundleRequest,
  updateConnectLinkBundleRequest,
} from "../schema/bundle-request"
import {
  connectLinkBundleAccountListResource,
  connectLinkBundleDetailResource,
  connectLinkBundleListResource,
  connectLinkBundleResource,
} from "../schema/bundle-resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope([
  "channels",
  "integrations",
])

/** The link, once the token is known to be authorized for every channel it offers (and any `extraProviders`). */
const findAuthorizedBundle = async (
  context: {
    workspace: { id: string }
    apiToken: { scopes: WorkspaceApiTokenScope[] | null | undefined }
  },
  id: string,
  extraProviders: readonly IntegrationType[] = [],
) => {
  const bundle = await connectLinkBundleService.getBundle({
    id,
    workspaceId: context.workspace.id,
  })
  assertTokenScopeForProviders(context.apiToken.scopes, [
    ...bundle.providers,
    ...extraProviders,
  ])
  return bundle
}

export const connectLinkBundlesPublicRouter = {
  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/connect-link-bundles",
      successStatus: 201,
      summary: "Create standing connect link",
      description:
        "Creates a reusable, login-free link that offers several channels at once (the Settings > Channels > Connect link dialog). Anyone who opens it can connect any number of accounts of the offered channels into this workspace until it expires or is turned off. Omit `providers` to offer every channel this workspace can connect by link, and `expiresInDays` for 7 days (`null` = until turned off). Send the returned `url` to the account owner, then poll `connectLinkBundles.get` (`connectedAccountCount`, `lastOpenedAt`) and `connectLinkBundles.listAccounts`. At most 100 links can be active at once (409 `connectLinkBundleLimitReached`, which waiting does not fix: turn one off; turned-off and expired ones do not count). No callbacks. For a one-account link with a signed callback use `connectLinks.create`.",
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
        visibility: "hidden",
      }),
    })
    .input(createConnectLinkBundleRequest)
    .output(connectLinkBundleDetailResource)
    .errors(possibleErrorsOnCreatingConnectLinkBundle)
    .handler(async ({ context, input }) => {
      context.resHeaders?.set("Cache-Control", "no-store")
      const eligible = await resolveConnectableLinkProviders(
        context.workspace.id,
      )
      if (!input.providers && eligible.length === 0) {
        throw connectLinkNoChannelAvailableException()
      }
      const providers =
        input.providers ??
        eligible.filter((provider) =>
          tokenScopeAllowsProvider(context.apiToken.scopes, provider),
        )
      // Nothing asked for and none of the offered channels allowed: forbidden
      // (this throws), not a validation error.
      assertTokenScopeForProviders(
        context.apiToken.scopes,
        providers.length > 0 ? providers : eligible,
      )
      // Resolved before the link exists: nothing fallible is left after it commits.
      const shareUrl = await resolveBundleShareUrl(context.workspace)
      const { view, token } = await connectLinkBundleService.create({
        workspaceId: context.workspace.id,
        name: input.name,
        providers,
        eligibleProviders: eligible,
        expiresInDays: input.expiresInDays,
        ...resolveIssuer(context),
      })
      return toConnectLinkBundleDetail({
        view,
        eligibleProviders: eligible,
        shareUrl,
        token,
      })
    }),

  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/connect-link-bundles",
      summary: "List standing connect links",
      description:
        "Standing connect links of this workspace, active ones first and newest first, keyset-paged with `cursor`/`nextCursor`. Only links whose channels your token is all authorized for are listed. The URL is never returned here: read it with `connectLinkBundles.get`.",
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "hidden",
      }),
    })
    .input(listConnectLinkBundlesRequest)
    .output(connectLinkBundleListResource)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const [page, eligible] = await Promise.all([
        connectLinkBundleService.list({
          workspaceId: context.workspace.id,
          cursor: input.cursor,
          limit: input.limit,
          status: input.status,
          allowedProviders: providersAllowedByScopes(context.apiToken.scopes),
        }),
        resolveConnectableLinkProviders(context.workspace.id),
      ])
      return {
        data: page.data.map((view) =>
          toConnectLinkBundleResource(view, eligible),
        ),
        nextCursor: page.nextCursor,
      }
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/connect-link-bundles/{id}",
      summary: "Get standing connect link",
      description:
        "One standing connect link: `status`, channels, `unavailableProviders`, `connectedAccountCount`, `lastOpenedAt` and the `revision` that `connectLinkBundles.update` and `connectLinkBundles.rotate` need. For a full-access token `url` is the shareable link while the link is `active`; it is null for a read-only token and once the link is expired or turned off.",
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "hidden",
      }),
    })
    .input(getConnectLinkBundleRequest)
    .output(connectLinkBundleDetailResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      context.resHeaders?.set("Cache-Control", "no-store")
      const workspaceId = context.workspace.id
      const [view, eligible, shareUrl] = await Promise.all([
        connectLinkBundleService.get({ id: input.id, workspaceId }),
        resolveConnectableLinkProviders(workspaceId),
        resolveBundleShareUrl(context.workspace),
      ])
      assertTokenScopeForProviders(
        context.apiToken.scopes,
        view.bundle.providers,
      )
      // The URL is a credential that lets a stranger attach accounts, so a
      // read-only token never receives it.
      const token =
        context.apiToken.permission === "full"
          ? await connectLinkBundleService.revealToken(view.bundle)
          : null
      return toConnectLinkBundleDetail({
        view,
        eligibleProviders: eligible,
        shareUrl,
        token,
      })
    }),

  listAccounts: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/connect-link-bundles/{id}/accounts",
      summary: "List standing connect link accounts",
      description:
        "Accounts connected through this link that are still connected, newest first, keyset-paged with `cursor`/`nextCursor`. `connectionId` identifies the channel each one created.",
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "hidden",
      }),
    })
    .input(listConnectLinkBundleAccountsRequest)
    .output(connectLinkBundleAccountListResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const bundle = await findAuthorizedBundle(context, input.id)
      const page = await connectLinkBundleService.listAccounts({
        bundle,
        before: input.cursor,
        limit: input.limit,
      })
      return {
        data: page.data.map(toConnectLinkBundleAccountResource),
        nextCursor: page.nextCursor,
      }
    }),

  update: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/connect-link-bundles/{id}",
      summary: "Update standing connect link",
      description:
        "Renames the link and/or replaces its channel list; the URL stays the same. Send the `revision` you last read as `expectedRevision`: a stale one is refused with 409 `connectLinkBundleStale`. Removing a channel immediately cancels that channel's connections still in progress. Only an `active` link can be changed (410 otherwise).",
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
        visibility: "hidden",
      }),
    })
    .input(updateConnectLinkBundleRequest)
    .output(connectLinkBundleResource)
    .errors(possibleErrorsOnEditingConnectLinkBundle)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await findAuthorizedBundle(context, input.id, input.providers)
      const eligible = await resolveConnectableLinkProviders(workspaceId)
      const view = await connectLinkBundleService.update({
        id: input.id,
        workspaceId,
        expectedRevision: input.expectedRevision,
        name: input.name,
        providers: input.providers,
        eligibleProviders: eligible,
      })
      return toConnectLinkBundleResource(view, eligible)
    }),

  rotate: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/connect-link-bundles/{id}/rotate",
      summary: "Replace standing connect link URL",
      description:
        'The "New link" action: the link keeps its id, channels and connected accounts but gets a new `url`; the old URL stops working at once and connections still in progress on it are cancelled. Send the `revision` you last read as `expectedRevision` (409 `connectLinkBundleStale` if stale). Only an `active` link can be re-keyed (410 otherwise).',
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
        readOnlyHint: false,
        visibility: "hidden",
      }),
    })
    .input(rotateConnectLinkBundleRequest)
    .output(connectLinkBundleDetailResource)
    .errors(possibleErrorsOnEditingConnectLinkBundle)
    .handler(async ({ context, input }) => {
      context.resHeaders?.set("Cache-Control", "no-store")
      const workspaceId = context.workspace.id
      await findAuthorizedBundle(context, input.id)
      // Read before the mutation: a failed lookup afterwards would answer an error for a rotate that committed.
      const [eligible, shareUrl] = await Promise.all([
        resolveConnectableLinkProviders(workspaceId),
        resolveBundleShareUrl(context.workspace),
      ])
      const { view, token } = await connectLinkBundleService.rotate({
        id: input.id,
        workspaceId,
        expectedRevision: input.expectedRevision,
      })
      return toConnectLinkBundleDetail({
        view,
        eligibleProviders: eligible,
        shareUrl,
        token,
      })
    }),

  revoke: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/connect-link-bundles/{id}",
      summary: "Turn off standing connect link",
      description:
        "Irreversibly turns the link off: its URL stops working at once and connections still in progress are cancelled. Accounts already connected stay connected. Turning off a link that is already off succeeds; an expired link is read-only (410).",
      tags: ["Connections"],
      spec: mcpSpec({
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: false,
        visibility: "hidden",
      }),
    })
    .input(getConnectLinkBundleRequest)
    .output(connectLinkBundleResource)
    .errors(possibleErrorsOnRevokingConnectLinkBundle)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      await findAuthorizedBundle(context, input.id)
      // Read before the mutation: a failed lookup afterwards would answer an error for a turn-off that committed.
      const eligible = await resolveConnectableLinkProviders(workspaceId)
      const view = await connectLinkBundleService.revoke({
        id: input.id,
        workspaceId,
      })
      return toConnectLinkBundleResource(view, eligible)
    }),
}
