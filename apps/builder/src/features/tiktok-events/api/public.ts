import { tiktokEventsService } from "@chatbotx.io/business"
import {
  possibleErrorsOnMutatingTiktokEvents,
  possibleErrorsOnReadingTiktokEvents,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  connectTiktokEventsRequest,
  disconnectTiktokEventsResponse,
  listTiktokEventsRequest,
  listTiktokEventsResponse,
  sendTiktokTestEventRequest,
  sendTiktokTestEventResponse,
  tiktokEventsConnectionResponse,
  updateTiktokEventsRequest,
} from "../schema/public"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

const TAGS = ["TikTok Events"]

/**
 * TikTok Events API: confirmed, paid Inbox orders reported to a TikTok pixel
 * as `Purchase` events, matched by the buyer's hashed phone and email.
 */
export const tiktokEventsPublicRouter = {
  getConnection: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tiktok-events/connection",
      summary: "Get the TikTok Events connection",
      description:
        "The pixel confirmed, paid Inbox orders are reported to, the test event code and whether orders from other channels are reported. The access token is never returned.",
      tags: TAGS,
    })
    .output(tiktokEventsConnectionResponse)
    .errors(possibleErrorsOnReadingTiktokEvents)
    .handler(({ context }) =>
      tiktokEventsService.getConnection(context.workspace.id),
    ),

  connect: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tiktok-events/connection",
      summary: "Connect TikTok Events",
      description:
        "Asks TikTok whether the access token may send events to the pixel, then saves both (replacing an earlier connection). A token TikTok refuses is 422 `tiktokPermissionDenied` and nothing is saved; when TikTok cannot be reached the connection is saved with `tokenVerified: false`. From then on every confirmed, paid Inbox order from a TikTok conversation (or every order with `sendAllOrders`) whose buyer has a phone or email is sent once as a `Purchase`. Check it with `tiktokEvents.sendTestEvent`.",
      tags: TAGS,
    })
    .input(connectTiktokEventsRequest)
    .output(tiktokEventsConnectionResponse)
    .errors(possibleErrorsOnMutatingTiktokEvents)
    .handler(({ context, input }) =>
      tiktokEventsService.connect({
        ...input,
        workspaceId: context.workspace.id,
        userId: null,
      }),
    ),

  update: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/tiktok-events/connection",
      summary: "Update the TikTok Events connection",
      description:
        "Sets or clears the test event code and turns reporting of orders from other channels on or off.",
      tags: TAGS,
    })
    .input(updateTiktokEventsRequest)
    .output(tiktokEventsConnectionResponse)
    .errors(possibleErrorsOnMutatingTiktokEvents)
    .handler(({ context, input }) =>
      tiktokEventsService.update({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  disconnect: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/tiktok-events/connection",
      summary: "Disconnect TikTok Events",
      description:
        "Removes the pixel and token. Events not sent yet are skipped; the history stays.",
      tags: TAGS,
    })
    .output(disconnectTiktokEventsResponse)
    .errors(possibleErrorsOnMutatingTiktokEvents)
    .handler(({ context }) =>
      tiktokEventsService.disconnect(context.workspace.id),
    ),

  sendTestEvent: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tiktok-events/test-event",
      summary: "Send a TikTok test event",
      description: `Sends one test \`Purchase\` (value 1 USD) with a test event code, to see it in Events Manager → Test events. Answers TikTok's refusal (\`ok: false\` with its code and message) when the pixel or token is wrong.`,
      tags: TAGS,
    })
    .input(sendTiktokTestEventRequest)
    .output(sendTiktokTestEventResponse)
    .errors(possibleErrorsOnMutatingTiktokEvents)
    .handler(({ context, input }) =>
      tiktokEventsService.sendTestEvent({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  listEvents: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tiktok-events/events",
      summary: "List TikTok events",
      description: `The events sent to TikTok, newest first, with their status (\`pending\`, \`sent\`, \`failed\`, \`skipped\`) and TikTok's error. Page with \`nextCursor\`.`,
      tags: TAGS,
    })
    .input(listTiktokEventsRequest)
    .output(listTiktokEventsResponse)
    .errors(possibleErrorsOnReadingTiktokEvents)
    .handler(({ context, input }) =>
      tiktokEventsService.listEvents({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),
}
