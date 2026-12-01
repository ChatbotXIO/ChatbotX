import { z } from "zod"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingTwilioNumbers,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { getAudioCodesEndpoint } from "../lib/connect-audiocodes"
import { listTwilioNumbersForConnect } from "../lib/connect-twilio"
import {
  getAudioCodesEndpointInternalRequest,
  listTwilioNumbersInternalRequest,
} from "../schema/request"
import {
  audiocodesEndpointResource,
  twilioNumberResource,
} from "../schema/resource"

export const voicePrivateAPIs = {
  // POST: the Auth Token travels in the body, never a query string.
  listTwilioNumbers: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/voice/twilio/numbers",
      summary: "List Twilio numbers for the Voice connect picker",
      tags: ["Integrations"],
    })
    .input(listTwilioNumbersInternalRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(twilioNumberResource) }))
    .errors(possibleErrorsOnListingTwilioNumbers)
    .handler(async ({ input }) => ({
      data: await listTwilioNumbersForConnect(input),
    })),

  getAudioCodesEndpoint: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/voice/audiocodes/endpoint",
      summary: "Get the AudioCodes endpoint (token never included)",
      tags: ["Integrations"],
    })
    .input(getAudioCodesEndpointInternalRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(z.object({ data: audiocodesEndpointResource }))
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ input }) => ({
      data: await getAudioCodesEndpoint(input.workspaceId),
    })),
}
