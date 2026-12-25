import { messengerIntegrationService } from "@chatbotx.io/business"
import { replacePageToken } from "@chatbotx.io/connections/messenger-system-user"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  createCapiRoutes,
  createChannelReadRoutes,
  createCoexistRoute,
  createHandoverResumeFlowRoute,
} from "@/features/channel-integrations/api/public"
import {
  resolveActingUserId,
  resolveConnectActor,
} from "@/features/connections/lib/resolve-connect-actor"
import {
  possibleErrorsOnConnectingWithSystemUserToken,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnUpdatingSystemUserToken,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { disconnectMessenger } from "../actions/disconnect-messenger"
import { createCommentHelperRoutes } from "../comment-helpers/api/routes"
import { toStoredMessengerPersona } from "../lib/public-settings-input"
import {
  buildMessengerCallbackUrl,
  connectSystemUserPagesAsOwner,
  previewSystemUserPagesAsOwner,
} from "../lib/system-user-connect"
import {
  patchMessengerSettings,
  updateMessenger,
} from "../lib/update-messenger-settings"
import { findIntegrationMessenger } from "../queries"
import {
  messengerChannelIdSchema,
  messengerSettingsPublicResource,
  patchMessengerSettingsPublicRequest,
  updateMessengerSettingsPublicRequest,
} from "../schema/public"
import {
  connectWithSystemUserTokenRequest,
  connectWithSystemUserTokenResponse,
  updateSystemUserTokenRequest,
  updateSystemUserTokenResponse,
} from "../schema/system-user"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")

export const messengerChannelsPublicRouter = {
  ...createChannelReadRoutes("messenger"),
  ...createHandoverResumeFlowRoute("messenger"),
  ...createCoexistRoute("messenger"),
  ...createCapiRoutes("messenger"),
  ...createCommentHelperRoutes(workspaceTokenAuthAPI),
  connectWithSystemUserToken: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/messenger-channels/system-user/connect",
      summary: "Connect Messenger Pages with System User token",
      description:
        "Connects Facebook Pages to Messenger with a Meta System User access token you paste instead of logging in with Facebook. Get a token in Meta Business Suite → Business settings → Users → System users → Generate token, choosing the Meta app of this account (the platform's Meta app, or a Meta app of your own) and the permissions pages_show_list, pages_messaging, pages_manage_metadata and pages_read_engagement; assign the Pages to the System User with Full control, and set Token expiration to Never (an expiring token cannot be refreshed: its Pages stop working when it lapses; the preview reports `tokenExpiresAt`). The token is verified with Meta and discarded: only each Page's own token is stored. When the token belongs to a Meta app this account does not hold, the call fails with 400 `metaTokenForAnotherApp` naming the app (`data.appId`, `data.appName`); when the call acts as the workspace owner on the cloud edition (an account API token of the owner, or the owner's MCP connection; a workspace API token never does), that app is added to the account as its own Meta app by its id alone, in the same call, and the token is checked again; otherwise the owner adds it by verifying the token once in the builder. For an app added that way Meta cannot check the token type, so a System User token is assumed (only a Page token is refused), and the app's webhooks are not signature-verified. When `app.source` is `ownApp`, messages arrive only after the workspace owner enters the Callback URL and Verify token shown in the builder (Messenger settings → the Page's integration info) in the Meta app's Webhooks and subscribes the listed fields. The response never carries the app's verify token or any secret. Call without `pageIds` first: no Page is connected and the response (`mode: preview`) lists the app, the permissions and every Page the token reaches with `selectable`, `unavailableReason`, `connectedWhere` (`this_workspace` / `other_workspace`, the latter not selectable) and the `integrationId` of one already here. Then call again with `pageIds` (1 to 20 ids from that list): the response (`mode: connect`) has one outcome per Page, in request order, so a partial success is visible: `connected` (check `warning`: `subscriptionFailed` means messages may not arrive: call `messengerChannels.updateSystemUserToken` with the same token and `applyTo: page` to re-subscribe), `alreadyConnected` (with its `integrationId`), `connectedInAnotherWorkspace`, `notListed`, `missingTask`, `missingPageToken`, `quotaExceeded`, `failed` (see `failureReason` and `detail`; a Page refused because the Meta app changed while connecting arrives here, never as a request error). A Page connected this way shows `connectedWith: system_user` in `messengerChannels.list`; replace its token later with `messengerChannels.updateSystemUserToken`. Send an `Idempotency-Key` header to make a retried connect safe. Never send the token anywhere else: it is not logged or returned.",
      tags: ["Channels"],
    })
    .input(connectWithSystemUserTokenRequest)
    .output(connectWithSystemUserTokenResponse)
    .errors(possibleErrorsOnConnectingWithSystemUserToken)
    .handler(async ({ context, input }) => {
      const caller = {
        workspace: context.workspace,
        userId: resolveActingUserId(context),
        accessToken: input.accessToken,
      }
      return input.pageIds
        ? await connectSystemUserPagesAsOwner({
            ...caller,
            actor: resolveConnectActor(context),
            pageIds: input.pageIds,
          })
        : await previewSystemUserPagesAsOwner(caller)
    }),

  updateSystemUserToken: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/messenger-channels/{id}/system-user-token",
      summary: "Update Messenger System User token",
      description:
        "Replaces the stored Page token of a Messenger channel with one from a new Meta System User token, for example after the System User or its permissions changed. Use it for a channel with `connectedWith: system_user` (a Page connected with a System User token has no Facebook login to reconnect) or to switch a Facebook-login channel to a System User token. `id` is the Messenger channel id from `messengerChannels.list`. The token must belong to the same Meta app as the Page and, for a `system_user` Page, to the same System User (otherwise 409 `messengerSystemUserMismatch`: disconnect and connect again). Generate it as in `messengerChannels.connectWithSystemUserToken`. `applyTo: same_system_user` also updates this workspace's other Pages of the same System User and app that the token lists. With `dryRun: true` nothing is saved: each Page reports the outcome it would get with its permission changes (`permissions.added` / `removed`, null when unknown). The response also reports `tokenExpiresAt` (Unix seconds; 0 never, null unreported): an expiring token cannot be refreshed, so its Pages stop working when it lapses. Without it every Page reports `updated`, `subscriptionFailed` (token saved, webhook re-subscription failed: call again with the same token and `applyTo: page`, which re-subscribes the Page), `notListed`, `missingTask`, `missingPageToken`, `quotaExceeded` (the plan's channel limit stopped a Page that needed to be reactivated; the other Pages are still updated), `failed` (an unexpected error on one Page; the other Pages are still updated and nothing changed on this one) or `conflict` (see `conflictReason`; nothing changed). A `needs_reauth` or degraded Page recovers. When `app.source` is `ownApp`, messages arrive only after the workspace owner enters the Callback URL and Verify token shown in the builder (Messenger settings → the Page's integration info) in the Meta app's Webhooks and subscribes the listed fields. The token is never stored, logged or returned.",
      tags: ["Channels"],
    })
    .input(updateSystemUserTokenRequest)
    .output(updateSystemUserTokenResponse)
    .errors(possibleErrorsOnUpdatingSystemUserToken)
    .handler(
      async ({ context, input }) =>
        await replacePageToken({
          workspaceId: context.workspace.id,
          integrationId: input.id,
          accessToken: input.accessToken,
          applyTo: input.applyTo,
          dryRun: input.dryRun,
          redirectUrl: await buildMessengerCallbackUrl(),
        }),
    ),

  updateTagSync: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/messenger-channels/{id}/tag-sync",
      summary: "Enable or disable tag sync for Messenger channel",
      description:
        "Toggles whether this Messenger channel's page tags sync into the workspace as contact tags.",
      tags: ["Channels"],
    })
    .input(
      z.object({
        id: zodBigintAsString().describe(
          "Messenger channel (integration) id. Get it from `messengerChannels.list`.",
        ),
        enabled: z.boolean().describe("Whether tag sync should be enabled."),
      }),
    )
    .output(z.object({ syncTagEnabledAt: z.date().nullable() }))
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const syncTagEnabledAt = await messengerIntegrationService.updateTagSync({
        workspaceId: context.workspace.id,
        integrationId: input.id,
        enabled: input.enabled,
      })
      return { syncTagEnabledAt }
    }),

  getSettings: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/messenger-channels/{id}/settings",
      summary: "Get Messenger channel settings",
      description:
        "Returns a Messenger page's welcome flow, persistent menu, personas and ice breakers. Use `messengerChannels.patchSettings` to change some of them, or `messengerChannels.updateSettings` to replace all of them.",
      tags: ["Channels"],
    })
    .input(z.object({ id: messengerChannelIdSchema }))
    .output(messengerSettingsPublicResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) =>
      messengerSettingsPublicResource.parse(
        await findIntegrationMessenger({
          workspaceId: context.workspace.id,
          id: input.id,
        }),
      ),
    ),

  updateSettings: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/messenger-channels/{id}/settings",
      summary: "Replace Messenger channel settings",
      description:
        "Saves a Messenger page's welcome flow, persistent menu, personas and ice breakers, and pushes them to Facebook. Replaces every field, so read them with `messengerChannels.getSettings` first, or use `messengerChannels.patchSettings` to change only some.",
      successStatus: 204,
      tags: ["Channels"],
    })
    .input(updateMessengerSettingsPublicRequest)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const { id, personas, ...settings } = input
      await updateMessenger(
        { workspaceId: context.workspace.id, id },
        { ...settings, personas: personas.map(toStoredMessengerPersona) },
      )
    }),

  patchSettings: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/messenger-channels/{id}/settings",
      summary: "Update Messenger channel settings",
      description:
        "Changes only the settings you send (welcome flow, persistent menu, personas, ice breakers, mark-read) and keeps the others as saved, then pushes them to Facebook. `personas`, when sent, is the full list: a persona left out is deleted. Use `messengerChannels.updateSettings` to replace everything at once.",
      successStatus: 204,
      tags: ["Channels"],
    })
    .input(patchMessengerSettingsPublicRequest)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const { id, personas, ...changes } = input
      await patchMessengerSettings(
        { workspaceId: context.workspace.id, id },
        { ...changes, personas: personas?.map(toStoredMessengerPersona) },
      )
    }),

  disconnect: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/messenger-channels/{id}",
      summary: "Disconnect Messenger channel",
      description:
        "Disconnects a Facebook Page from this workspace, as the Disconnect button in Settings → Channels does: unsubscribes the Page from the app, ends its running history sync and removes its Conversions API events; a running contact scan stops at its next page. Contacts and conversations are kept. Works on a trial-expired workspace. A transient Meta error while unsubscribing fails the request; retry it. When an Instagram account of the same Page is still connected, the Page keeps the subscription Instagram needs and a Meta error while narrowing it is only logged. Find its id with `messengerChannels.list`.",
      successStatus: 204,
      tags: ["Channels"],
    })
    .input(z.object({ id: messengerChannelIdSchema }))
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await disconnectMessenger({
        workspaceId: context.workspace.id,
        id: input.id,
      })
    }),
}
