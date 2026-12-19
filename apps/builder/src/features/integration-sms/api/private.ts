import { z } from "zod"
import { possibleErrorsOnListingTwilioNumbers } from "@/lib/orpc/orpc-error-helper"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { listTwilioSmsNumbersForConnect } from "../lib/connect-twilio-sms"
import { listTwilioSmsNumbersInternalRequest } from "../schema/request"
import { twilioSmsNumberResource } from "../schema/resource"

export const smsPrivateAPIs = {
  // POST: the Auth Token travels in the body, never a query string.
  // Same function as the public `smsChannels.listTwilioNumbers` procedure.
  listTwilioNumbers: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/sms/twilio/numbers",
      summary: "List Twilio numbers for the SMS connect picker",
      tags: ["Integrations"],
    })
    .input(listTwilioSmsNumbersInternalRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(twilioSmsNumberResource) }))
    .errors(possibleErrorsOnListingTwilioNumbers)
    .handler(async ({ input }) => ({
      data: await listTwilioSmsNumbersForConnect(input),
    })),
}
