import {
  channelHealthResource,
  inboxService,
  listInboxContactCountsResponse,
  publishDestinationService,
} from "@chatbotx.io/business"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { listInboxContactCounts, listInboxes } from "../queries"
import {
  getInboxChannelHealth,
  refreshInboxChannelInfo,
} from "../queries/channel-health"
import {
  inboxHealthPublicRequest,
  listInboxAvatarsPublicRequest,
  listInboxAvatarsResponse,
  publicInboxResource,
  publicListInboxesResponse,
  publicListInboxResponse,
  publishInboxesRequest,
  updateInboxPublicRequest,
} from "../schema/action"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("inbox")
// Reading a channel's account, token and webhook, and renaming its inbox from
// it, are channel operations: they need the `channels` scope.
const channelsTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")

export const inboxesPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/inboxes",
      summary: "List inboxes",
      description:
        "List connected inboxes with their internal IDs. Use `id` as the `inboxId` parameter when sending messages or flows to a contact. The external/platform-side id (e.g. a TikTok username) is available as `sourceId` — the deprecated `inboxes.listChannels` alias returned that value as `id` instead.",
      tags: ["Channels"],
    })
    .input(publishInboxesRequest)
    .output(publicListInboxResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await listInboxes({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  getHealth: channelsTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/inboxes/{id}/health",
      summary: "Get inbox channel health",
      description:
        "Reads the inbox's channel account and connection health: name, platform id, token validity and expiry, granted scopes, webhook subscription and channel-specific facts (followers, quality rating, pending updates…). Channels with a readable API (Messenger, Instagram, Threads, WhatsApp, Telegram, LINE, Zalo OA, TikTok) are read live; others show stored data (`source: database`). Cached up to 10 minutes; call `inboxes.refreshInfo` for a fresh read. `error.type` `authorization` means the stored token was refused: reconnect the channel (a Messenger Page connected with a System User token has no login: paste a new token with `messengerChannels.updateSystemUserToken`).",
      tags: ["Channels"],
    })
    .input(inboxHealthPublicRequest)
    .output(channelHealthResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await getInboxChannelHealth({
          workspaceId: context.workspace.id,
          inboxId: input.id,
        }),
    ),

  refreshInfo: channelsTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/inboxes/{id}/refresh-info",
      summary: "Refresh inbox channel info",
      description:
        "Reads the inbox's channel now (bypassing the 10-minute cache), stores the account name the channel reports on the inbox, and returns the fresh health. Does not refresh or change the access token.",
      tags: ["Channels"],
    })
    .input(inboxHealthPublicRequest)
    .output(channelHealthResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await refreshInboxChannelInfo({
          workspaceId: context.workspace.id,
          inboxId: input.id,
        }),
    ),

  listAvatars: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/inboxes/avatars",
      summary: "List inbox page pictures",
      description:
        "Returns the profile picture URL of each given inbox's page (Facebook, Instagram, Threads), the same picture the Inbox conversation header and the Posts pickers show. Use it to show which page a contact talks to. Inboxes of other channels have no page picture and are left out.",
      tags: ["Channels"],
    })
    .input(listInboxAvatarsPublicRequest)
    .output(listInboxAvatarsResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => ({
      data: await publishDestinationService.listInboxAvatars({
        inboxIds: input.inboxIds,
        workspaceId: context.workspace.id,
      }),
    })),

  listContactCounts: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/inboxes/contact-counts",
      summary: "Count contacts per inbox",
      description:
        "Returns how many contacts have messaged each inbox (page) of the workspace, the same total the dashboard inbox cards and the channel settings lists show. Inboxes with no contact are left out. Use `inboxes.list` for inbox names.",
      tags: ["Channels"],
    })
    .output(listInboxContactCountsResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context }) => await listInboxContactCounts(context.workspace.id),
    ),

  update: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/inboxes/{id}",
      summary: "Update inbox settings",
      description:
        "Changes an inbox setting that applies to every channel. Currently `markReadOnOutbound`: mark the conversation read when a message is sent to it. Read the current value from `inboxes.list`.",
      tags: ["Channels"],
    })
    .input(updateInboxPublicRequest)
    .output(publicInboxResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const inbox =
        input.markReadOnOutbound === undefined
          ? await inboxService.findByIdOrFail({ workspaceId, id: input.id })
          : await inboxService.updateMarkReadOnOutbound({
              workspaceId,
              id: input.id,
              enabled: input.markReadOnOutbound,
            })
      return publicInboxResource.parse(inbox)
    }),

  listChannels: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/channels",
      summary: "List channels",
      description:
        "Deprecated — use `inboxes.list` instead; its `id` is the internal inbox id, while this route returned the external/platform-side id (e.g. a TikTok username) as `id`, now exposed there as `sourceId`. Kept for backward compatibility; hidden from MCP/CLI tool listings.",
      deprecated: true,
      tags: ["Channels"],
    })
    .input(publishInboxesRequest)
    .output(publicListInboxesResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const result = await listInboxes({
        ...input,
        workspaceId: context.workspace.id,
      })
      return {
        ...result,
        data: result.data.map(({ sourceId, ...inbox }) => ({
          ...inbox,
          id: sourceId,
        })),
      }
    }),
}
