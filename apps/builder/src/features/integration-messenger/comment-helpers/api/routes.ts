import { z } from "zod"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnStartingCommentHelperConnect,
} from "@/lib/orpc/orpc-error-helper"
import type { workspaceTokenAuthAPIForScope } from "@/orpc"
import { commentHelperOperations } from "../lib/operations"
import {
  commentHelperChannelIdSchema,
  commentHelperConnectLinkRequest,
  commentHelperInviteResource,
  commentHelperOverviewResource,
  commentHelperSettingsSchema,
  createdCommentHelperInviteResource,
  patchCommentHelperSettingsRequest,
  removeCommentHelperRequest,
  revokeCommentHelperInviteRequest,
} from "../schema"

const tags = ["Channels"]

/**
 * Comment helper accounts ("nick phụ") of a Messenger page: other Facebook
 * users with a role on the page whose page token answers and likes comments,
 * so the page admin's account takes less of Facebook's scrutiny. Adding one is
 * a Facebook login in the person's browser, so the API hands out the link.
 *
 * A factory composed into `messengerChannelsPublicRouter` (like the shared
 * CAPI routes), so these share its `channels` scope and its registration.
 */
export const createCommentHelperRoutes = (
  workspaceTokenAuthAPI: ReturnType<typeof workspaceTokenAuthAPIForScope>,
) => ({
  getCommentHelpers: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/messenger-channels/{id}/comment-helpers",
      summary: "Get Messenger comment helper accounts",
      description:
        "Returns the page's helper account switches and its helper accounts (at most `limit`), with each one's status. Tokens are never returned.",
      tags,
    })
    .input(z.object({ id: commentHelperChannelIdSchema }))
    .output(commentHelperOverviewResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await commentHelperOperations.get({
          workspaceId: context.workspace.id,
          channelId: input.id,
        }),
    ),

  getCommentHelperConnectLink: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/messenger-channels/{id}/comment-helpers/connect-link",
      summary: "Get Messenger comment helper connect link",
      description:
        "Returns the link that adds a helper account: a workspace super admin opens it signed in, then logs in to Facebook with the helper account (use a private window, or log the page admin out first, since Facebook signs in whoever is already logged in). The helper must have a role on the page that can manage comments. Answers `helperAccountLimitReached` when the page is full, unless `reconnect` is set.",
      tags,
    })
    .input(commentHelperConnectLinkRequest)
    .output(
      z.object({
        url: z.string().describe("Open in a browser to log the helper in."),
      }),
    )
    .errors(possibleErrorsOnStartingCommentHelperConnect)
    .handler(
      async ({ context, input }) =>
        await commentHelperOperations.getConnectLink({
          workspaceId: context.workspace.id,
          channelId: input.id,
          reconnect: input.reconnect,
        }),
    ),

  patchCommentHelperSettings: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/messenger-channels/{id}/comment-helpers/settings",
      summary: "Update Messenger comment helper settings",
      description:
        "Changes the page's helper account switches; fields left out keep their value.",
      tags,
    })
    .input(patchCommentHelperSettingsRequest)
    .output(commentHelperSettingsSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const { id, ...patch } = input
      return await commentHelperOperations.updateSettings({
        workspaceId: context.workspace.id,
        channelId: id,
        patch,
      })
    }),

  removeCommentHelper: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/messenger-channels/{id}/comment-helpers/{helperId}",
      summary: "Remove Messenger comment helper account",
      description:
        "Removes a helper account and its stored token from the page.",
      successStatus: 204,
      tags,
    })
    .input(removeCommentHelperRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await commentHelperOperations.remove({
        workspaceId: context.workspace.id,
        channelId: input.id,
        id: input.helperId,
      })
    }),

  createCommentHelperInvite: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/messenger-channels/{id}/comment-helpers/invites",
      summary: "Create Messenger comment helper invite link",
      description:
        "Returns a link the owner of a helper Facebook account opens to add it to the page, without signing in. One link adds one account, works for 24 hours and can be revoked. The account must have a page role that can manage comments and must not be the account that connected the page. Answers `helperAccountLimitReached` when the page is full. The URL is returned only here.",
      tags,
    })
    .input(z.object({ id: commentHelperChannelIdSchema }))
    .output(createdCommentHelperInviteResource)
    .errors(possibleErrorsOnStartingCommentHelperConnect)
    .handler(
      async ({ context, input }) =>
        await commentHelperOperations.createInvite({
          workspaceId: context.workspace.id,
          channelId: input.id,
        }),
    ),

  listCommentHelperInvites: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/messenger-channels/{id}/comment-helpers/invites",
      summary: "List Messenger comment helper invite links",
      description:
        "Lists the page's invite links that can still be used (not used, revoked or expired). URLs are not returned.",
      tags,
    })
    .input(z.object({ id: commentHelperChannelIdSchema }))
    .output(z.object({ items: z.array(commentHelperInviteResource) }))
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => ({
      items: await commentHelperOperations.listInvites({
        workspaceId: context.workspace.id,
        channelId: input.id,
      }),
    })),

  revokeCommentHelperInvite: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/messenger-channels/{id}/comment-helpers/invites/{inviteId}",
      summary: "Revoke Messenger comment helper invite link",
      description:
        "Stops an unused invite link from working. A link already used, revoked or expired answers 404.",
      successStatus: 204,
      tags,
    })
    .input(revokeCommentHelperInviteRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await commentHelperOperations.revokeInvite({
        workspaceId: context.workspace.id,
        channelId: input.id,
        id: input.inviteId,
      })
    }),
})
