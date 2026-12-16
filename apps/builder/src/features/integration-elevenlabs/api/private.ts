import { z } from "zod"
import { possibleErrorsOnListingElevenLabsVoices } from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { listElevenLabsVoices } from "../queries"
import { listElevenLabsVoicesFields } from "../schema/request"
import { elevenLabsVoicesResource } from "../schema/resource"

/** The voice picker's call: the same function as the public `listVoices`, behind the `broadcast` page permission of Posts. */
export const elevenlabsAPIs = {
  privateListElevenLabsVoicesAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/integrations/elevenlabs/voices",
      summary: "List ElevenLabs voices",
      tags: ["Posts"],
    })
    .input(listElevenLabsVoicesFields.extend({ workspaceId: z.string() }))
    .output(elevenLabsVoicesResource)
    .errors(possibleErrorsOnListingElevenLabsVoices)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(
      async ({ input }) =>
        await listElevenLabsVoices({
          language: input.language,
          refresh: input.refresh,
          workspaceId: input.workspaceId,
        }),
    ),
}
