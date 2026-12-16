import { SEEDANCE_VENDORS } from "@chatbotx.io/utils/video-models"
import { z } from "zod"

export const connectSeedanceSchema = z.object({
  apiKey: z.string().trim().min(1),
  /** Who issued the key; asked, never guessed: the key is sent to them. */
  vendor: z.enum(SEEDANCE_VENDORS),
})
