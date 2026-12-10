import { integrationElevenLabsService } from "@chatbotx.io/business"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingElevenLabsVoices,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { findIntegrationElevenLabs, listElevenLabsVoices } from "../queries"
import {
  elevenLabsSettingsSchema,
  listElevenLabsVoicesFields,
} from "../schema/request"
import {
  elevenLabsVoicesResource,
  integrationElevenLabsResource,
} from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("integrations")
// The model decides what every voice-over is charged at, so changing it needs
// the `settings` scope (the settings page is super-admin only), like Seedance.
const settingsWriteAPI = workspaceTokenAuthAPIForScope("settings")

export const elevenlabsPublicRouter = {
  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/integrations/elevenlabs/settings",
      summary: "Get ElevenLabs voice settings",
      description:
        "Whether ElevenLabs is connected, its speech `model` and `models`, the ones that can be chosen. Connect ElevenLabs with `connections.create` (provider `elevenlabs`, credential `apiKey`). The seller pays ElevenLabs directly, per character read.",
      tags: ["Integrations"],
    })
    .output(integrationElevenLabsResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context }) =>
      findIntegrationElevenLabs({ workspaceId: context.workspace.id }),
    ),

  update: settingsWriteAPI
    .route({
      method: "PUT",
      path: "/v1/integrations/elevenlabs/settings",
      summary: "Update ElevenLabs voice settings",
      description:
        "Saves the speech model new voice-overs use: `eleven_flash_v2_5` (fast, half the price per character, up to 40,000 characters a request) or `eleven_v3` (more natural, up to 5,000). Both read Vietnamese. Free: nothing is sent to ElevenLabs. 404 when ElevenLabs is not connected.",
      tags: ["Integrations"],
    })
    .input(elevenLabsSettingsSchema)
    .output(integrationElevenLabsResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await integrationElevenLabsService.updateSettings({
        ...input,
        workspaceId: context.workspace.id,
      })
      return await findIntegrationElevenLabs({
        workspaceId: context.workspace.id,
      })
    }),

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
