import type {
  AdvertisingNetwork,
  HiddenFeature,
  IntegrationType,
} from "@chatbotx.io/database/partials"
import { tenantService } from "../enterprise/tenant/service"
import { ChatbotXException } from "../errors"
import { integrationGoogleAdsService } from "../integration-google-ads/service"
import { integrationTiktokAdsService } from "../integration-tiktok-ads/service"
import { logger } from "../logger"
import type { MessagingAdsIntegrationRef } from "../messaging-ads-connection/scope"
import { messagingAdsConnectionService } from "../messaging-ads-connection/service"
import { workspaceService } from "../workspace/service"
import type { ConnectionKind } from "./reporting-schema"
import { loadChannelSources, loadWorkspaceSource } from "./reporting-sources"

/** The white-label feature that hides each ad network (`Tenant.hiddenFeatures`; `ads` hides them all). */
export const HIDDEN_FEATURE_BY_NETWORK: Readonly<
  Record<AdvertisingNetwork, HiddenFeature>
> = {
  meta: "ads.meta",
  google: "ads.google",
  tiktok: "ads.tiktok",
}

export const isAdsNetworkHidden = (
  hiddenFeatures: ReadonlySet<HiddenFeature>,
  network: AdvertisingNetwork,
): boolean =>
  hiddenFeatures.has("ads") ||
  hiddenFeatures.has(HIDDEN_FEATURE_BY_NETWORK[network])

export async function resolveWorkspaceHiddenFeatures(
  workspaceId: string,
): Promise<ReadonlySet<HiddenFeature>> {
  const { tenantId } = await workspaceService.findById({ id: workspaceId })
  return await tenantService.resolveHiddenFeatures({ tenantId })
}

/** The ad network each connection kind belongs to. */
export const NETWORK_BY_CONNECTION_KIND: Readonly<
  Record<ConnectionKind, AdvertisingNetwork>
> = {
  adsWide: "meta",
  clickToMessage: "meta",
  googleAds: "google",
  tiktokAds: "tiktok",
}

/** What one connect creates or renews: the exact connection, so an existing one never opens another. */
export type AdsConnectionTarget =
  | { kind: "adsWide" }
  | {
      kind: "clickToMessage"
      channel: MessagingAdsIntegrationRef["channel"]
      integrationId: string
    }
  | { kind: "googleAds" }
  | { kind: "tiktokAds" }

/**
 * The ad connection an engine provider's connect creates (Google Ads connects
 * through the connection engine; Meta and TikTok through the Ads connect flow).
 */
export const ADS_CONNECTION_TARGET_BY_PROVIDER: Readonly<
  Partial<Record<IntegrationType, AdsConnectionTarget>>
> = {
  googleAds: { kind: "googleAds" },
}

/** Whether this exact connection already exists (a reconnect of it, not a new one). */
async function hasExistingConnection(
  workspaceId: string,
  target: AdsConnectionTarget,
): Promise<boolean> {
  switch (target.kind) {
    case "adsWide":
      return (await loadWorkspaceSource(workspaceId)) !== null
    case "clickToMessage":
      return (
        (await messagingAdsConnectionService.findForIntegration({
          workspaceId,
          channel: target.channel,
          integrationId: target.integrationId,
        })) !== null
      )
    case "googleAds":
      return await integrationGoogleAdsService.hasIntegration(workspaceId)
    case "tiktokAds":
      return (
        (await integrationTiktokAdsService.findByWorkspaceId(workspaceId)) !==
        null
      )
    default:
      return target satisfies never
  }
}

/**
 * Whether a connect of `target` may go on: always on a visible network; on a
 * network the tenant hides only to renew a connection that already exists
 * (the same Ads-wide connection, the same channel integration's
 * Click-to-Message connection), never to make a new one.
 */
export async function isAdsConnectionAllowed(input: {
  workspaceId: string
  target: AdsConnectionTarget
}): Promise<boolean> {
  const hiddenFeatures = await resolveWorkspaceHiddenFeatures(input.workspaceId)
  if (
    !isAdsNetworkHidden(
      hiddenFeatures,
      NETWORK_BY_CONNECTION_KIND[input.target.kind],
    )
  ) {
    return true
  }
  return await hasExistingConnection(input.workspaceId, input.target)
}

export const adsNetworkHiddenErrorCode = "adsNetworkHidden"

/** {@link isAdsConnectionAllowed}, refusing with `adsNetworkHidden` (403); the builder translates it. */
export async function assertAdsConnectionAllowed(input: {
  workspaceId: string
  target: AdsConnectionTarget
}): Promise<void> {
  if (!(await isAdsConnectionAllowed(input))) {
    throw new ChatbotXException(
      "This ad network is not available on this platform.",
      adsNetworkHiddenErrorCode,
      403,
    )
  }
}

/**
 * The networks the workspace holds at least one connection of, among those
 * the tenant hides: their management pages stay reachable. Nothing is read
 * when no network is hidden. Each network is read on its own and never
 * rejects: a network whose read failed counts as connected (its pages stay
 * reachable; they report their own read failures), so one failing lookup
 * never breaks the workspace layout or locks a connection out of management.
 */
export async function listHiddenNetworksWithConnection(
  workspaceId: string,
  hiddenFeatures: ReadonlySet<HiddenFeature>,
): Promise<ReadonlySet<AdvertisingNetwork>> {
  const hiddenNetworks = (
    Object.keys(HIDDEN_FEATURE_BY_NETWORK) as AdvertisingNetwork[]
  ).filter((network) => isAdsNetworkHidden(hiddenFeatures, network))
  const results = await Promise.allSettled(
    hiddenNetworks.map((network) =>
      HAS_ANY_CONNECTION_BY_NETWORK[network](workspaceId),
    ),
  )
  return new Set(
    hiddenNetworks.filter((network, index) => {
      const result = results[index]
      if (result?.status === "fulfilled") {
        return result.value
      }
      logger.warn(
        { err: result?.reason, workspaceId, network },
        "Hidden ad network connection lookup failed; its pages stay reachable",
      )
      return true
    }),
  )
}

/** Whether the workspace holds any connection of the network. */
const HAS_ANY_CONNECTION_BY_NETWORK: Readonly<
  Record<AdvertisingNetwork, (workspaceId: string) => Promise<boolean>>
> = {
  meta: async (workspaceId) =>
    (await loadWorkspaceSource(workspaceId)) !== null ||
    (await loadChannelSources(workspaceId)).length > 0,
  google: (workspaceId) =>
    integrationGoogleAdsService.hasIntegration(workspaceId),
  tiktok: async (workspaceId) =>
    (await integrationTiktokAdsService.findByWorkspaceId(workspaceId)) !== null,
}
