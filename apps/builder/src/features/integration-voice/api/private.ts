import { z } from "zod"
import { possibleErrorsOnListingTwilioNumbers } from "@/lib/orpc/orpc-error-helper"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { listTwilioNumbersForConnect } from "../lib/connect-twilio"
import { listTwilioNumbersInternalRequest } from "../schema/request"
import { twilioNumberResource } from "../schema/resource"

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
}
