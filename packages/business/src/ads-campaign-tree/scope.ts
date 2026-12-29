import {
  type AdvertisingNetwork,
  advertisingNetworks,
} from "@chatbotx.io/database/partials"
import type { TreeAccountScope } from "@chatbotx.io/database/repositories"
import {
  isAdsNetworkHidden,
  resolveWorkspaceHiddenFeatures,
} from "../ads-analytics/network-visibility"
import { adsSettingsService } from "../ads-settings/service"

/** The networks the tenant shows (never a hidden one), narrowed to `network` when asked. */
export async function visibleNetworksOf(
  workspaceId: string,
  network: AdvertisingNetwork | undefined,
): Promise<AdvertisingNetwork[]> {
  const hiddenFeatures = await resolveWorkspaceHiddenFeatures(workspaceId)
  return advertisingNetworks.options.filter(
    (candidate) =>
      !isAdsNetworkHidden(hiddenFeatures, candidate) &&
      (network === undefined || network === candidate),
  )
}

/** The accounts the workspace chose (Meta, TikTok); every account of a network with no choice. */
export async function accountScopeOf(
  workspaceId: string,
): Promise<TreeAccountScope> {
  const selection = await adsSettingsService.getAdAccountSelection(workspaceId)
  return {
    ...(selection.meta ? { meta: selection.meta } : {}),
    ...(selection.tiktok ? { tiktok: selection.tiktok } : {}),
  }
}
