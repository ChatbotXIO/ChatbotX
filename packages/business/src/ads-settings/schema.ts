import { adsPhoneCountModes } from "@chatbotx.io/database/partials"
import { z } from "zod"

/** Most ids one list may hold (Meta caps what one login lists far below this). */
export const MAX_SELECTED_AD_ACCOUNTS = 500

const metaAdAccountId = z.string().regex(/^act_\d+$/, "act_<digits>")
const tiktokAdvertiserId = z.string().regex(/^\d+$/, "digits only")

const selection = (id: z.ZodString) =>
  z.array(id).min(1).max(MAX_SELECTED_AD_ACCOUNTS).nullable()

const MODE_DESCRIPTION =
  "How phones from ads are counted in reports: `perAdClick` (one per contact and ad click, the default), `perContact` (one per contact) or `perMessage` (one per message that carried a phone)."
const META_DESCRIPTION =
  "The Meta ad accounts (`act_<digits>`, ids from `ads.listReportingAdAccounts`) the Ads menu works with. `null` is every account the connections list, the default. A list is an explicit choice: accounts added later are not in it. Reports, totals, export, the ad account filter and on/off or advice actions cover only these accounts; data recording and attribution are never stopped for the others."
const TIKTOK_DESCRIPTION =
  "The TikTok advertiser ids (from `ads.listConnectionStatuses`, `tiktokAds.advertisers`) the Ads menu works with. `null` is every advertiser of the connection, the default. Same rules as `meta`."

export const adsSettingsSchema = z.object({
  phoneCountMode: adsPhoneCountModes.describe(MODE_DESCRIPTION),
  adAccounts: z
    .object({
      meta: selection(metaAdAccountId).describe(META_DESCRIPTION),
      tiktok: selection(tiktokAdvertiserId).describe(TIKTOK_DESCRIPTION),
    })
    .describe("The ad accounts the Ads menu works with, per network."),
})

/** A key left out keeps its saved value; `null` returns a network to "all accounts". */
export const updateAdsSettingsSchema = z.object({
  phoneCountMode: adsPhoneCountModes.describe(MODE_DESCRIPTION).optional(),
  adAccounts: z
    .object({
      meta: selection(metaAdAccountId).describe(META_DESCRIPTION).optional(),
      tiktok: selection(tiktokAdvertiserId)
        .describe(TIKTOK_DESCRIPTION)
        .optional(),
    })
    .optional()
    .describe(
      "The ad accounts the Ads menu works with, per network; a network left out keeps its saved selection.",
    ),
})
