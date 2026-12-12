import { z } from "zod"
import {
  possibleErrorsOnConnectingTwilioSms,
  possibleErrorsOnDeletingSmsChannel,
  possibleErrorsOnListingResource,
  possibleErrorsOnListingTwilioNumbers,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  connectTwilioSms,
  disconnectSmsChannel,
  listSmsChannels,
  listTwilioSmsNumbersForConnect,
} from "../lib/connect-twilio-sms"
import {
  connectTwilioSmsRequest,
  smsChannelIdRequest,
  smsTwilioCredentialsRequest,
} from "../schema/request"
import {
  smsChannelResource,
  smsNumberConnectResultResource,
  twilioSmsNumberResource,
} from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")

// The Auth Token travels only in POST bodies (never a query string), is
// stored encrypted and is never returned.
export const smsPublicRouter = {
  listTwilioNumbers: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/sms-channels/twilio/numbers",
      summary: "List Twilio numbers for SMS",
      description:
        "Lists the phone numbers of a Twilio account (Account SID + Auth Token) so you can pick which to connect with `smsChannels.connectTwilio`. Credentials travel only in this POST body, never in a query string. Each number says whether it is SMS-capable, whether it is already connected in this workspace (`connectedInboxId`) and what handles its inbound SMS today (`inUseBy`: its own SMS URL or a TwiML App; connecting never edits the number's own settings). Invalid credentials fail with `TWILIO_AUTH_FAILED`. Changes nothing.",
      tags: ["Channels"],
    })
    .input(smsTwilioCredentialsRequest)
    .output(z.object({ data: z.array(twilioSmsNumberResource) }))
    .errors(possibleErrorsOnListingTwilioNumbers)
    .handler(async ({ context, input }) => ({
      data: await listTwilioSmsNumbersForConnect({
        accountSid: input.accountSid,
        authToken: input.authToken,
        workspaceId: context.workspace.id,
      }),
    })),

  connectTwilio: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/sms-channels/twilio",
      summary: "Connect Twilio numbers for SMS",
      description:
        "Connects Twilio phone numbers as SMS inboxes, one inbox per number, behind one Twilio Messaging Service. Credentials travel only in this POST body and are stored encrypted. Get the number sids from `smsChannels.listTwilioNumbers`. Returns one result per requested sid: `connected` (with `inboxId`), `duplicated` or `failed` (with a `reason` code: notFound, notSmsCapable, inOtherService, duplicated, unknown). Each number is one SMS inbox and uses one channel of the plan. Nothing is sent to a contact until they are opted in to SMS (the Set SMS Opt-In flow step, a START reply, or `contacts.update` with `smsOptIn`). Invalid credentials fail with `TWILIO_AUTH_FAILED`; a concurrent connect for the same Twilio account fails with `SMS_CONNECT_IN_PROGRESS` (409), so retry shortly.",
      tags: ["Channels"],
    })
    .input(connectTwilioSmsRequest)
    .output(z.object({ data: z.array(smsNumberConnectResultResource) }))
    .errors(possibleErrorsOnConnectingTwilioSms)
    .handler(async ({ context, input }) => {
      const { results } = await connectTwilioSms({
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
      path: "/v1/sms-channels",
      summary: "List SMS channels",
      description:
        "Lists the connected SMS numbers of this workspace with the ids other routes need (channel id, inbox id). Credentials are never returned. Each number is one SMS inbox; nothing is sent to a contact until they are opted in to SMS.",
      tags: ["Channels"],
    })
    .output(z.object({ data: z.array(smsChannelResource) }))
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context }) => ({
      data: await listSmsChannels(context.workspace.id),
    })),

  disconnect: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/sms-channels/{id}",
      summary: "Disconnect SMS channel",
      description:
        "Disconnects an SMS number and its inbox, and removes the number from the Messaging Service (the service is deleted with its last number). The number's own Twilio settings are never changed. Credentials travel only in POST bodies, so none is needed here. Get the id from `smsChannels.list`.",
      successStatus: 204,
      tags: ["Channels"],
    })
    .input(smsChannelIdRequest)
    .errors(possibleErrorsOnDeletingSmsChannel)
    .handler(async ({ context, input }) => {
      await disconnectSmsChannel({
        workspaceId: context.workspace.id,
        id: input.id,
        user: null,
      })
    }),
}
