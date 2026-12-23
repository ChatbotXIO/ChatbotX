import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const tiktokPersonalAccountIdRequest = z.object({
  id: zodBigintAsString().describe(
    "TikTok personal account id. Get it from `tiktokPersonal.list`.",
  ),
})

export const tiktokPersonalQrLoginIdRequest = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe("QR login id from `tiktokPersonal.startQrLogin`."),
})
