import { devicePlatformTypes } from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const expoProjectIdSchema = z.string().trim().min(1).max(128).optional()

export const registerDeviceTokenRequest = z.object({
  workspaceId: zodBigintAsString().optional(),
  platform: devicePlatformTypes,
  token: z.string().min(1),
  expoProjectId: expoProjectIdSchema,
})

export const unregisterDeviceTokenRequest = z.object({
  token: z.string().min(1),
})
