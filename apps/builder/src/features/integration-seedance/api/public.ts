import { integrationSeedanceService } from "@chatbotx.io/business"
import { z } from "zod"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { findIntegrationSeedance } from "../queries"
import { seedanceSettingsSchema } from "../schema/request"
import { integrationSeedanceResource } from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("integrations")
// Changing the defaults changes what every AI video is charged at, so it needs
// the `settings` scope (the settings page is super-admin only), like the
// translation provider choice.
const settingsWriteAPI = workspaceTokenAuthAPIForScope("settings")

const updateSeedanceSettingsRequest = seedanceSettingsSchema.partial().extend({
  model: z
    .string()
    .optional()
    .describe(
      "Another video model (`ai.aiVideo.model.id` of `socialPostsAi.getStatus` lists what is known). The saved resolution is re-checked against it: a model that does not make it answers 422, so send a `resolution` it makes in the same call.",
    ),
})

export const seedancePublicRouter = {
  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/integrations/seedance/settings",
      summary: "Get Seedance video settings",
      description:
        "Use it before changing the defaults of AI videos: whether Seedance is connected, its `model`, the saved default `resolution` and `watermark`, and `resolutions`, the resolutions this model makes. Connect Seedance with `connections.create` (provider `seedance`).",
      tags: ["Integrations"],
    })
    .output(integrationSeedanceResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context }) =>
      findIntegrationSeedance({ workspaceId: context.workspace.id }),
    ),

  update: settingsWriteAPI
    .route({
      method: "PUT",
      path: "/v1/integrations/seedance/settings",
      summary: "Update Seedance video settings",
      description:
        "Saves the defaults new AI videos use when `socialPostsAi.createMedia` sends no `resolution` or `watermark`; send only what changes. The resolution must be one the model makes (422 otherwise, also after a `model` change). A higher resolution costs more. Free: nothing is sent to the provider. 404 when Seedance is not connected.",
      tags: ["Integrations"],
    })
    .input(updateSeedanceSettingsRequest)
    .output(integrationSeedanceResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await integrationSeedanceService.updateSettings({
        ...input,
        workspaceId: context.workspace.id,
      })
      return await findIntegrationSeedance({
        workspaceId: context.workspace.id,
      })
    }),
}
