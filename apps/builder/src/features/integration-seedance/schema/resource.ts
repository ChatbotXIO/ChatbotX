import { AI_VIDEO_RESOLUTIONS } from "@chatbotx.io/utils/video-models"
import { z } from "zod"

export const integrationSeedanceResource = z.object({
  connected: z.boolean().describe("A Seedance account is connected."),
  model: z.string().nullable().describe("The connected video model, or null."),
  resolution: z
    .enum(AI_VIDEO_RESOLUTIONS)
    .nullable()
    .describe("The saved default resolution, or null when not connected."),
  resolutions: z
    .array(z.enum(AI_VIDEO_RESOLUTIONS))
    .describe("The resolutions the connected model makes (empty when none)."),
  watermark: z
    .boolean()
    .nullable()
    .describe("The saved default watermark, or null when not connected."),
})
export type IntegrationSeedanceResource = z.infer<
  typeof integrationSeedanceResource
>
