import type { ConnectLinkBundleView } from "@chatbotx.io/business/connect-link-bundle"
import type { IntegrationType } from "@chatbotx.io/database/partials"
import type { ConnectLinkBundleAccountRow } from "@chatbotx.io/database/repositories"
import type { ConnectLinkBundlePrivateDetail } from "../schema/bundle-private"
import type {
  ConnectLinkBundleAccountResource,
  ConnectLinkBundleDetailResource,
  ConnectLinkBundleResource,
} from "../schema/bundle-resource"
import type { BundleShareUrl } from "./bundle-share-url"
import type { LinkProviderCandidates } from "./connectable-link-providers"

/** Never exposes the token hash, its ciphertext or the issuer columns. */
export const toConnectLinkBundleResource = (
  { bundle, status, connectedAccountCount }: ConnectLinkBundleView,
  eligibleProviders: readonly IntegrationType[],
): ConnectLinkBundleResource => ({
  id: bundle.id,
  name: bundle.name,
  status,
  providers: bundle.providers,
  unavailableProviders: bundle.providers.filter(
    (provider) => !eligibleProviders.includes(provider),
  ),
  revision: bundle.revision,
  connectedAccountCount,
  lastOpenedAt: bundle.lastOpenedAt?.toISOString() ?? null,
  expiresAt: bundle.expiresAt?.toISOString() ?? null,
  createdAt: bundle.createdAt.toISOString(),
})

/** The link plus its shareable `url`, or null when the caller has no token to build it from. */
export const toConnectLinkBundleDetail = (input: {
  view: ConnectLinkBundleView
  eligibleProviders: readonly IntegrationType[]
  shareUrl: BundleShareUrl
  token: string | null
}): ConnectLinkBundleDetailResource => ({
  ...toConnectLinkBundleResource(input.view, input.eligibleProviders),
  url: input.token ? input.shareUrl(input.token) : null,
})

/** The Settings dialog's detail: the public detail plus which channels it may tick and which are not set up yet. */
export const toConnectLinkBundlePrivateDetail = (input: {
  view: ConnectLinkBundleView
  candidates: LinkProviderCandidates
  shareUrl: BundleShareUrl
  token: string | null
}): ConnectLinkBundlePrivateDetail => ({
  ...toConnectLinkBundleDetail({
    view: input.view,
    eligibleProviders: input.candidates.connectable,
    shareUrl: input.shareUrl,
    token: input.token,
  }),
  connectableProviders: input.candidates.connectable,
  notSetUpProviders: input.candidates.notSetUp,
})

export const toConnectLinkBundleAccountResource = (
  account: ConnectLinkBundleAccountRow,
): ConnectLinkBundleAccountResource => ({
  id: account.id,
  provider: account.provider,
  connectionId: account.connectionId,
  displayName: account.displayName,
  connectedAt: account.connectedAt?.toISOString() ?? null,
})
