import type { AdvertisingNetwork } from "@chatbotx.io/database/partials"
import type { AdsInventoryAdapter } from "../types"
import { googleInventoryAdapter } from "./google"
import { metaInventoryAdapter } from "./meta"
import { tiktokInventoryAdapter } from "./tiktok"

/** One entry per network: the only way shared code reaches a network's reads. */
export const ADS_INVENTORY_ADAPTERS: Record<
  AdvertisingNetwork,
  AdsInventoryAdapter
> = {
  meta: metaInventoryAdapter,
  google: googleInventoryAdapter,
  tiktok: tiktokInventoryAdapter,
}
