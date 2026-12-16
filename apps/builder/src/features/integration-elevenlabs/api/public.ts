import { possibleErrorsOnListingElevenLabsVoices } from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { listElevenLabsVoices } from "../queries"
import { listElevenLabsVoicesFields } from "../schema/request"
import { elevenLabsVoicesResource } from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("integrations")

export const elevenlabsPublicRouter = {
  listVoices: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/integrations/elevenlabs/voices",
      summary: "List ElevenLabs voices",
      description:
        "The voices of the connected ElevenLabs account (at most 500), each with its `voiceId`, `name`, `gender`, `accent`, the `languages` it is verified for and a `previewUrl` to hear it. Pick one by sending its `voiceId` as `voice` of `socialPostsAi.updateAiChoices` (`task` `voice`, `integrationId` `elevenlabs`) or as `voiceName` of `socialPostsAi.createMedia`. The list is kept for 6 hours; `refresh: true` asks ElevenLabs again. Costs no credits. 404 when ElevenLabs is not connected; 409 `elevenLabsKeyRejected` when ElevenLabs rejects the saved key (connect it again); 502 `elevenLabsUnavailable` when the list could not be loaded.",
      tags: ["Integrations"],
    })
    .input(listElevenLabsVoicesFields)
    .output(elevenLabsVoicesResource)
    .errors(possibleErrorsOnListingElevenLabsVoices)
    .handler(({ context, input }) =>
      listElevenLabsVoices({
        language: input.language,
        refresh: input.refresh,
        workspaceId: context.workspace.id,
      }),
    ),
}
