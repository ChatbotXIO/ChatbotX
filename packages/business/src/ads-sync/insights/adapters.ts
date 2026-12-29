import type { AdvertisingNetwork } from "@chatbotx.io/database/partials"
import { googleInsightsAdapter } from "./google"
import { metaInsightsAdapter } from "./meta"
import { tiktokInsightsAdapter } from "./tiktok"
import type { AdsInsightsAdapter } from "./types"

/** One insights adapter per network; shared code never branches on the network. */
export const ADS_INSIGHTS_ADAPTERS: Record<
  AdvertisingNetwork,
  AdsInsightsAdapter
> = {
  meta: metaInsightsAdapter,
  google: googleInsightsAdapter,
  tiktok: tiktokInsightsAdapter,
}
