import { advertisingInventoryRepository } from "@chatbotx.io/database/repositories"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import { getSyncOverlays, type SyncOverlay } from "../ads-sync/summaries"
import { channelIntegrationService } from "../channel-integration/service"
import { resolveCredentialOwnerIdForWorkspace } from "../google-ads/owner"
import { integrationGoogleAdsService } from "../integration-google-ads/service"
import { integrationTiktokAdsService } from "../integration-tiktok-ads/service"
import { logger } from "../logger"
import { platformCredentialService } from "../platform-credential/service"
import {
  isAdsNetworkHidden,
  NETWORK_BY_CONNECTION_KIND,
  resolveWorkspaceHiddenFeatures,
} from "./network-visibility"
import type {
  ClickToMessageConnection,
  ConnectionKind,
  ConnectionStatus,
  ConnectionStatuses,
  ConnectionStatusItem,
  ReportingAdAccounts,
} from "./reporting-schema"
import {
  channelIntegrationLabel,
  loadChannelSources,
  loadWorkspaceSource,
  resolveReportingSources,
  storedHealth,
} from "./reporting-sources"

/**
 * Every ad account reachable through any reporting source, with the sources
 * and whether the list is complete (a failed source or a cut list leaves it
 * incomplete).
 */
export async function listReportingAdAccounts(input: {
  workspaceId: string
  /** The settings screen lists every account, each flagged `selected`; reports list only the chosen ones. */
  includeUnselected?: boolean
}): Promise<ReportingAdAccounts> {
  const { accounts, accountsComplete, selectedAccountIds, sources } =
    await resolveReportingSources(input.workspaceId, {
      includeUnselected: input.includeUnselected ?? false,
    })
  const { overlayByAccountKey, accounts: inventoryAccounts } =
    await getSyncOverlays(input.workspaceId)
  const notSyncedOverlay: SyncOverlay = {
    lastSyncedAt: null,
    syncHealth: "notSynced",
  }
  return {
    data: accounts.map(({ accountStatus, ...account }) => ({
      ...account,
      network: "meta",
      status: accountStatus,
      selected:
        selectedAccountIds === null || selectedAccountIds.has(account.id),
      ...(overlayByAccountKey.get(`meta:${account.id}`) ?? notSyncedOverlay),
    })),
    otherNetworks: inventoryAccounts.flatMap((account) =>
      account.network === "meta" || account.tombstonedAt
        ? []
        : [
            {
              id: account.accountKey,
              name: account.name,
              network: account.network,
              currency: account.currency,
              timezone: account.timezone,
              providerStatus: account.providerStatus,
              selected: account.lifecycle !== "notSelected",
              ...(overlayByAccountKey.get(
                `${account.network}:${account.accountKey}`,
              ) ?? notSyncedOverlay),
            },
          ],
    ),
    complete: accountsComplete,
    sources,
  }
}

/** The workspace's Ads-wide connection (a singleton: its absence is a state to show). */
async function adsWideItems(
  workspaceId: string,
): Promise<ConnectionStatusItem[]> {
  const source = await loadWorkspaceSource(workspaceId)
  return [
    {
      kind: "adsWide",
      network: "meta",
      label: null,
      status: source ? await storedHealth(source, Date.now()) : "notConnected",
    },
  ]
}

/**
 * Every ads-eligible channel integration with its Click-to-Message Ads state,
 * connected or not: the integrations of each channel table plus the workspace's
 * channel connections, no Graph call. An Instagram account connected through
 * native login cannot run these ads (`unsupported`). No credential leaves this
 * function.
 */
export async function listMessagingAdsIntegrations(input: {
  workspaceId: string
}): Promise<ClickToMessageConnection[]> {
  const [integrations, stored] = await Promise.all([
    Promise.all(
      adsEligibleChannelTypes.options.map((channel) =>
        channelIntegrationService.list({
          workspaceId: input.workspaceId,
          channel,
        }),
      ),
    ),
    loadChannelSources(input.workspaceId),
  ])
  const now = Date.now()
  const statusByIntegration = new Map<string, ConnectionStatus>()
  for (const source of stored) {
    if (source.ref.kind === "channel") {
      statusByIntegration.set(
        `${source.ref.channel}:${source.ref.integrationId}`,
        await storedHealth(source, now),
      )
    }
  }
  return integrations.flat().flatMap((integration) => {
    const channel = adsEligibleChannelTypes.safeParse(integration.channel)
    if (!channel.success) {
      return []
    }
    const status = integration.adsEligible
      ? (statusByIntegration.get(`${channel.data}:${integration.id}`) ??
        "notConnected")
      : "unsupported"
    return [
      {
        kind: "clickToMessage",
        network: "meta",
        channel: channel.data,
        integrationId: integration.id,
        inboxId: integration.inboxId,
        label:
          channelIntegrationLabel(channel.data, integration) ??
          integration.name,
        status,
      },
    ]
  })
}

async function googleAdsItems(
  workspaceId: string,
): Promise<ConnectionStatusItem[]> {
  const setup = await integrationGoogleAdsService.getPublicSetup(workspaceId)
  if (!setup.connected) {
    return [
      {
        kind: "googleAds",
        network: "google",
        label: null,
        status: "notConnected",
      },
    ]
  }
  return [
    {
      kind: "googleAds",
      network: "google",
      label: setup.descriptiveName ?? setup.customerId,
      // An unfinished setup still holds a working grant: only a lapsed one needs a reconnect.
      status:
        setup.readiness === "needs_reauth" ? "reconnectRequired" : "connected",
    },
  ]
}

async function tiktokAdsItems(
  workspaceId: string,
): Promise<ConnectionStatusItem[]> {
  const row = await integrationTiktokAdsService.findByWorkspaceId(workspaceId)
  if (row) {
    // The token does not expire and has no stored state: only the sync's evidence says it must be
    // reconnected (every access path of it lost for that reason), the same evidence the
    // `reconnect` attention item opens from, so the two never disagree.
    const accessEvidence =
      await advertisingInventoryRepository.findAuthorizationAccessEvidence({
        workspaceId,
        authorizationKind: "tiktokAds",
        authorizationId: row.id,
      })
    return [
      {
        kind: "tiktokAds",
        network: "tiktok",
        label: row.advertisers[0]?.name ?? null,
        status:
          accessEvidence.hasReconnectRequiredPath &&
          !accessEvidence.hasActivePath
            ? "reconnectRequired"
            : "connected",
        capability: "available",
        advertisers: row.advertisers,
      },
    ]
  }
  const credential = await platformCredentialService.resolveForOwner({
    ownerId: await resolveCredentialOwnerIdForWorkspace(workspaceId),
    type: "tiktokAds",
  })
  return [
    {
      kind: "tiktokAds",
      network: "tiktok",
      label: null,
      status: "notConnected",
      capability: credential ? "available" : "pending",
      advertisers: [],
    },
  ]
}

/** Each connection kind's one read. */
const CONNECTION_KIND_READERS: readonly {
  kind: ConnectionKind
  read: (workspaceId: string) => Promise<ConnectionStatusItem[]>
}[] = [
  { kind: "adsWide", read: adsWideItems },
  {
    kind: "clickToMessage",
    read: (workspaceId) => listMessagingAdsIntegrations({ workspaceId }),
  },
  { kind: "googleAds", read: googleAdsItems },
  { kind: "tiktokAds", read: tiktokAdsItems },
]

/** A connection of a hidden network stays listed while it exists (to reconnect or disconnect it); an absent one is not offered. */
const isExistingConnection = (item: ConnectionStatusItem): boolean =>
  item.status === "connected" || item.status === "reconnectRequired"

/**
 * The state of every ads connection of the workspace, invalid and expired ones
 * included: one query per kind (Google: its integration and connection), no
 * per-item calls and no Graph call. Each kind is read on its own: one that
 * fails is named in `unavailableKinds` and never hides the others. A network
 * the tenant's white-label policy hides (`Tenant.hiddenFeatures`) lists only
 * the connections the workspace already has, never a new one to make.
 */
export async function listConnectionStatuses(input: {
  workspaceId: string
}): Promise<ConnectionStatuses> {
  const { workspaceId } = input
  const hiddenFeatures = await resolveWorkspaceHiddenFeatures(workspaceId)
  const results = await Promise.allSettled(
    CONNECTION_KIND_READERS.map((reader) => reader.read(workspaceId)),
  )
  const items: ConnectionStatusItem[] = []
  const unavailableKinds: ConnectionKind[] = []
  results.forEach((result, index) => {
    const reader = CONNECTION_KIND_READERS[index]
    if (!reader) {
      return
    }
    const isHidden = isAdsNetworkHidden(
      hiddenFeatures,
      NETWORK_BY_CONNECTION_KIND[reader.kind],
    )
    if (result.status === "rejected") {
      logger.warn(
        { err: result.reason, workspaceId, kind: reader.kind },
        "Ads connection state could not be read",
      )
      // Hidden or not: an existing connection must not silently vanish because one read failed.
      unavailableKinds.push(reader.kind)
      return
    }
    items.push(
      ...(isHidden ? result.value.filter(isExistingConnection) : result.value),
    )
  })
  return { items, unavailableKinds }
}
