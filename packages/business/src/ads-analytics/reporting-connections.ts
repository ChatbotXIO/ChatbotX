import type { HiddenFeature } from "@chatbotx.io/database/partials"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import { channelIntegrationService } from "../channel-integration/service"
import { tenantService } from "../enterprise/tenant/service"
import { resolveCredentialOwnerIdForWorkspace } from "../google-ads/owner"
import { integrationGoogleAdsService } from "../integration-google-ads/service"
import { integrationTiktokAdsService } from "../integration-tiktok-ads/service"
import { platformCredentialService } from "../platform-credential/service"
import { workspaceService } from "../workspace/service"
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
  return {
    data: accounts.map(({ accountStatus, ...account }) => ({
      ...account,
      network: "meta",
      status: accountStatus,
      selected:
        selectedAccountIds === null || selectedAccountIds.has(account.id),
    })),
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
    return [
      {
        kind: "tiktokAds",
        network: "tiktok",
        label: row.advertisers[0]?.name ?? null,
        status: "connected",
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

/** The connection kinds each hidden feature removes (white-label). */
const KINDS_HIDDEN_BY_FEATURE: Record<
  HiddenFeature,
  readonly ConnectionKind[]
> = {
  ads: ["adsWide", "clickToMessage", "googleAds", "tiktokAds"],
  "ads.meta": ["adsWide", "clickToMessage"],
  "ads.google": ["googleAds"],
}

/**
 * The state of every ads connection of the workspace, invalid and expired ones
 * included: one query per kind (Google: its integration and connection), no
 * per-item calls and no Graph call. Kinds hidden by the tenant's white-label
 * policy (`Tenant.hiddenFeatures`) are neither read nor returned.
 */
export async function listConnectionStatuses(input: {
  workspaceId: string
}): Promise<ConnectionStatuses> {
  const { workspaceId } = input
  const { tenantId } = await workspaceService.findById({ id: workspaceId })
  const hiddenFeatures = await tenantService.resolveHiddenFeatures({ tenantId })
  const hiddenKinds = new Set<ConnectionKind>(
    [...hiddenFeatures].flatMap((feature) => KINDS_HIDDEN_BY_FEATURE[feature]),
  )
  const isShown = (kind: ConnectionKind) => !hiddenKinds.has(kind)
  const [adsWide, clickToMessage, googleAds, tiktokAds] = await Promise.all([
    isShown("adsWide") ? adsWideItems(workspaceId) : [],
    isShown("clickToMessage")
      ? listMessagingAdsIntegrations({ workspaceId })
      : [],
    isShown("googleAds") ? googleAdsItems(workspaceId) : [],
    isShown("tiktokAds") ? tiktokAdsItems(workspaceId) : [],
  ])
  return { items: [...adsWide, ...clickToMessage, ...googleAds, ...tiktokAds] }
}
