import { AI_VIDEO_RESOLUTIONS } from "@chatbotx.io/utils/video-models"
import { z } from "zod"

export const connectSeedanceSchema = z.object({
  apiKey: z.string().trim().min(1),
})
export type ConnectSeedanceSchema = z.infer<typeof connectSeedanceSchema>

/** The seller's defaults for new AI videos; a `createMedia` request may override both. */
export const seedanceSettingsSchema = z.object({
  resolution: z
    .enum(AI_VIDEO_RESOLUTIONS)
    .describe(
      "Default output resolution of new AI videos. It must be one the connected model makes (`resolutions` of `seedance.get`); a higher one costs more.",
    ),
  watermark: z
    .boolean()
    .describe(
      "Whether the provider stamps an `AI Generated` watermark on new AI videos.",
    ),
})
export type SeedanceSettingsSchema = z.infer<typeof seedanceSettingsSchema>
