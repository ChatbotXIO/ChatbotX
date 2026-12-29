import "server-only"
import { workspaceService } from "@chatbotx.io/business"
import { connectLinkBundleService } from "@chatbotx.io/business/connect-link-bundle"
import { toChannelType } from "@chatbotx.io/connections"
import type {
  ChannelType,
  IntegrationType,
} from "@chatbotx.io/database/partials"
import { resolveConnectableLinkProviders } from "./connectable-link-providers"
import { maskDisplayName } from "./mask-display-name"

/** Chips shown per card; the rest of that channel's accounts are summarised as "+N". */
const MAX_CHIPS_PER_CARD = 8

/** A connected account as the page may show it: the name is already masked. */
export type BundleAccountChip = { id: string; maskedName: string }

/** One channel the link offers and can connect right now. */
export type BundleCard = {
  provider: IntegrationType
  channel: ChannelType
  /** Accounts that are connected now, newest first. */
  accounts: BundleAccountChip[]
  /** Connected accounts beyond `accounts`. */
  hiddenAccountCount: number
}

export type BundlePageState =
  | { kind: "invalid" }
  | { kind: "turnedOff" }
  | { kind: "expired" }
  | { kind: "active"; workspaceName: string; cards: BundleCard[] }

/**
 * What the hosted page renders for a standing link. Names are masked here, on
 * the server, so a raw account name never reaches the browser.
 */
export const resolveBundlePage = async (
  token: string,
): Promise<BundlePageState> => {
  const view = await connectLinkBundleService.findByToken(token)
  if (!view) {
    return { kind: "invalid" }
  }
  if (view.status === "turned_off") {
    return { kind: "turnedOff" }
  }
  if (view.status === "expired") {
    return { kind: "expired" }
  }
  const { bundle } = view
  const [workspace, connectable, connected] = await Promise.all([
    workspaceService.findById({ id: bundle.workspaceId }),
    resolveConnectableLinkProviders(bundle.workspaceId),
    connectLinkBundleService.summarizeAccounts({
      bundle,
      perProvider: MAX_CHIPS_PER_CARD,
    }),
  ])
  const accountsByProvider = new Map(
    connected.map((entry) => [entry.provider, entry]),
  )
  const cards = bundle.providers
    .filter((provider) => connectable.includes(provider))
    .map((provider): BundleCard => {
      const entry = accountsByProvider.get(provider)
      return {
        provider,
        channel: toChannelType(provider),
        accounts: (entry?.newest ?? []).map((account) => ({
          id: account.id,
          maskedName: maskDisplayName(account.displayName),
        })),
        hiddenAccountCount: Math.max(
          0,
          (entry?.total ?? 0) - (entry?.newest.length ?? 0),
        ),
      }
    })
  return { kind: "active", workspaceName: workspace.name, cards }
}
