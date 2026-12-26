import { listHiddenNetworksWithConnection } from "@chatbotx.io/business/ads-analytics/network-visibility"
import type { AdvertisingNetwork } from "@chatbotx.io/database/partials"
import { cache } from "react"
import { resolveHiddenFeatures } from "./resolve-hidden-features"

/**
 * The ad networks the tenant hides but the workspace still holds a
 * connection of, resolved once per request: the sidebar and the Ads page
 * guards keep their management pages (Connections, Click-to-Message) open.
 * Nothing is read when no ad network is hidden.
 */
export const resolveAdsNetworksWithConnection = cache(
  async (workspaceId: string): Promise<ReadonlySet<AdvertisingNetwork>> =>
    await listHiddenNetworksWithConnection(
      workspaceId,
      await resolveHiddenFeatures(workspaceId),
    ),
)
