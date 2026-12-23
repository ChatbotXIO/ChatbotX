import { adsPhoneCountModes } from "@chatbotx.io/database/partials"
import { z } from "zod"

export const adsSettingsSchema = z.object({
  phoneCountMode: adsPhoneCountModes.describe(
    "How phones from ads are counted in reports: `perAdClick` (one per contact and ad click, the default), `perContact` (one per contact) or `perMessage` (one per message that carried a phone).",
  ),
})
