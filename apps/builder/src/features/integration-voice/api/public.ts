import { z } from "zod"
import {
  possibleErrorsOnConnectingAudioCodesVoice,
  possibleErrorsOnConnectingTwilioVoice,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnListingTwilioNumbers,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  connectAudioCodes,
  getAudioCodesEndpoint,
  regenerateAudioCodesToken,
} from "../lib/connect-audiocodes"
import {
  connectTwilio,
  disconnectVoiceChannel,
  listTwilioNumbersForConnect,
  listVoiceChannels,
} from "../lib/connect-twilio"
import {
  connectAudioCodesRequest,
  connectTwilioRequest,
  twilioCredentialsRequest,
  voiceChannelIdRequest,
} from "../schema/request"
import {
  audiocodesEndpointResource,
  audiocodesNumberConnectResultResource,
  twilioNumberConnectResultResource,
  twilioNumberResource,
  voiceChannelResource,
} from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")

// The Auth Token travels only in POST bodies (never a query string), is
// stored encrypted and is never returned.
export const voicePublicRouter = {
  listTwilioNumbers: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/voice-channels/twilio/numbers",
      summary: "List Twilio numbers",
      description:
        "Lists the phone numbers of a Twilio account (Account SID + Auth Token) so you can pick which to connect with `voiceChannels.connectTwilio`. Each number says whether it is voice-capable, whether it is already connected in this workspace (`connectedInboxId`) and what handles its calls today (`inUseBy`: connecting replaces it, disconnecting restores it). Invalid credentials fail with `TWILIO_AUTH_FAILED`. Changes nothing.",
      tags: ["Channels"],
    })
    .input(twilioCredentialsRequest)
    .output(z.object({ data: z.array(twilioNumberResource) }))
    .errors(possibleErrorsOnListingTwilioNumbers)
    .handler(async ({ context, input }) => ({
      data: await listTwilioNumbersForConnect({
        accountSid: input.accountSid,
        authToken: input.authToken,
        workspaceId: context.workspace.id,
      }),
    })),

  connectTwilio: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/voice-channels/twilio",
      summary: "Connect Twilio numbers",
      description:
        "Connects Twilio phone numbers as Voice inboxes, one inbox per number, and points each number's Voice URL and status callback at this app. Get the number sids from `voiceChannels.listTwilioNumbers`. Returns one result per requested sid: `connected` (with `inboxId`), `duplicated` (already connected in this or another workspace) or `failed` (with a `reason` code). Numbers routed by a SIP trunk cannot connect (`trunkAttached`). Each number uses one channel of the plan. Calls run the workspace's Default Reply flow. Invalid credentials fail with `TWILIO_AUTH_FAILED`.",
      tags: ["Channels"],
    })
    .input(connectTwilioRequest)
    .output(z.object({ data: z.array(twilioNumberConnectResultResource) }))
    .errors(possibleErrorsOnConnectingTwilioVoice)
    .handler(async ({ context, input }) => {
      const { results } = await connectTwilio({
        workspaceId: context.workspace.id,
        user: null,
        accountSid: input.accountSid,
        authToken: input.authToken,
        numberSids: input.numberSids,
      })
      return { data: results }
    }),

  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/voice-channels",
      summary: "List Voice channels",
      description:
        "Lists the connected Voice numbers of this workspace with the ids other routes need (channel id, inbox id). Credentials are never returned.",
      tags: ["Channels"],
    })
    .output(z.object({ data: z.array(voiceChannelResource) }))
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context }) => ({
      data: await listVoiceChannels(context.workspace.id),
    })),

  disconnect: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/voice-channels/{id}",
      summary: "Disconnect Voice channel",
      description:
        "Disconnects a Voice number and its inbox, and puts the Twilio number back on the Voice URL / TwiML App it had before it was connected (cleared when it had none). Get the id from `voiceChannels.list`.",
      successStatus: 204,
      tags: ["Channels"],
    })
    .input(voiceChannelIdRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await disconnectVoiceChannel({
        workspaceId: context.workspace.id,
        id: input.id,
        user: null,
      })
    }),

  connectAudioCodes: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/voice-channels/audiocodes",
      summary: "Connect AudioCodes numbers",
      description:
        "Connects phone numbers as Voice inboxes for an AudioCodes LiveHub \"AudioCodes Bot API\" bot connection, one inbox per number. The numbers are the numbers callers dial (the callee), not numbers LiveHub calls from. There is no provider call: LiveHub reaches this app through the workspace's Bot API URL and token. Returns `data` (one result per distinct number: `connected` with `inboxId`, `duplicated` (the number is held by another workspace, or by this workspace as Twilio) or `failed` with a `reason`) and `endpoint` (`botUrl`, `tokenPrefix`, `token`). `endpoint.token` is set only on the call that creates the credential; store it in LiveHub together with `botUrl` (the URL of the LiveHub AudioCodes Bot API bot connection). Later calls return `token: null`; use `voiceChannels.regenerateAudioCodesToken` if it was lost. `endpoint` is null when nothing connected and the workspace has no credential yet. A repeat call is safe. Each number uses one channel of the plan. Calls run the workspace's Default Reply flow.",
      tags: ["Channels"],
    })
    .input(connectAudioCodesRequest)
    .output(
      z.object({
        data: z.array(audiocodesNumberConnectResultResource),
        endpoint: audiocodesEndpointResource.nullable(),
      }),
    )
    .errors(possibleErrorsOnConnectingAudioCodesVoice)
    .handler(async ({ context, input }) => {
      const { results, endpoint } = await connectAudioCodes({
        workspaceId: context.workspace.id,
        user: null,
        phoneNumbers: input.phoneNumbers,
      })
      return { data: results, endpoint }
    }),

  getAudioCodesEndpoint: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/voice-channels/audiocodes/endpoint",
      summary: "Get AudioCodes endpoint",
      description:
        "Returns the Bot API URL (`botUrl`) and the token prefix (`tokenPrefix`) LiveHub is configured with. The token itself is never returned (`token` is null): it is shown once when created, so call `voiceChannels.regenerateAudioCodesToken` for a new one. Fails with 404 until a number is connected with `voiceChannels.connectAudioCodes`, and again after the last AudioCodes number is disconnected.",
      tags: ["Channels"],
    })
    .output(z.object({ data: audiocodesEndpointResource }))
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context }) => ({
      data: await getAudioCodesEndpoint(context.workspace.id),
    })),

  regenerateAudioCodesToken: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/voice-channels/audiocodes/token",
      summary: "Regenerate AudioCodes token",
      description:
        "Replaces the LiveHub token and returns the new one once (`data.token`). The old token stops working at once, so update the token in LiveHub right after, or live calls fail. Fails with 404 when no AudioCodes number is connected.",
      tags: ["Channels"],
    })
    .output(z.object({ data: audiocodesEndpointResource }))
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context }) => ({
      data: await regenerateAudioCodesToken({
        workspaceId: context.workspace.id,
        user: null,
      }),
    })),
}
