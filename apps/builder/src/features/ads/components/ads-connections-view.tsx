"use client"

import type {
  ConnectionStatus,
  ConnectionStatusItem,
} from "@chatbotx.io/business/ads-analytics/reporting-schema"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { DisconnectIntegrationDialog } from "@/features/common/components/disconnect-integration-dialog"
import { disconnectFacebookAdsAction } from "@/features/integration-facebook-ads/actions/disconnect.action"
import { useConnectMeta } from "@/features/integration-facebook-ads/hooks/use-connect-meta"
import { StatusBadge } from "@/features/integration-google-ads/components/status-badge"
import { googleAdsSettingsPath } from "@/features/integration-google-ads/lib/constants"
import { disconnectTiktokAdsAction } from "@/features/integration-tiktok-ads/actions/disconnect.action"
import { useConnectTiktokAds } from "@/features/integration-tiktok-ads/hooks/use-connect-tiktok-ads"
import { orpc } from "@/lib/orpc/query"
import { CONNECTION_STATUS_BADGE } from "../lib/connection-status-badge"
import { AdsPageHeader } from "./ads-page-header"
import { AdsSyncStatus } from "./ads-sync-status"

/** The Click-to-Message accounts are listed on their own page, not here. */
type ConnectionCardItem = Exclude<
  ConnectionStatusItem,
  { kind: "clickToMessage" }
>

const SKELETON_KEYS = ["a", "b"] as const

const kindKeyOf = (
  kind: ConnectionCardItem["kind"],
  part: "title" | "description",
): string => `ads.connections.kinds.${kind}.${part}`

/** Connect, reconnect and disconnect (with its confirmation) of one ads connection; the caller supplies the provider-specific connect hook and disconnect action. */
function AdsConnectionButtons({
  connect,
  connectLabelKey,
  disconnectAction,
  disconnectDescription,
  featureLabel,
  isConnecting,
  status,
  workspaceId,
}: {
  connect: () => void
  connectLabelKey: string
  disconnectAction: typeof disconnectFacebookAdsAction
  disconnectDescription: string
  featureLabel: string
  isConnecting: boolean
  status: ConnectionStatus
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const [disconnectOpen, setDisconnectOpen] = useState(false)
  const { execute: disconnect, isPending: isDisconnecting } = useAction(
    disconnectAction.bind(null, workspaceId),
    {
      onSuccess: () => {
        setDisconnectOpen(false)
        // Reports and source lists depend on this connection too.
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  return (
    <>
      {status === "connected" ? null : (
        <Button
          disabled={isConnecting}
          onClick={connect}
          size="sm"
          type="button"
        >
          {t(connectLabelKey)}
        </Button>
      )}
      {status === "notConnected" ? null : (
        <>
          <Button
            onClick={() => setDisconnectOpen(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("actions.disconnect")}
          </Button>
          <DisconnectIntegrationDialog
            description={disconnectDescription}
            featureLabel={featureLabel}
            isPending={isDisconnecting}
            onConfirm={() => disconnect()}
            onOpenChange={setDisconnectOpen}
            open={disconnectOpen}
            showTrigger={false}
          />
        </>
      )}
    </>
  )
}

function AdsWideActions({
  status,
  workspaceId,
}: {
  status: ConnectionStatus
  workspaceId: string
}) {
  const t = useTranslations()
  const { connect, isPending } = useConnectMeta(workspaceId, "adsConnections")
  const featureLabel = t(kindKeyOf("adsWide", "title"))
  return (
    <AdsConnectionButtons
      connect={connect}
      connectLabelKey={
        status === "reconnectRequired"
          ? "ads.overview.actions.reconnect"
          : "actions.connect"
      }
      disconnectAction={disconnectFacebookAdsAction}
      disconnectDescription={t("ads.connections.disconnect.description", {
        connection: featureLabel,
      })}
      featureLabel={featureLabel}
      isConnecting={isPending}
      status={status}
      workspaceId={workspaceId}
    />
  )
}

/** Max advertisers listed on the card; the rest is "+N". */
const MAX_LISTED_ADVERTISERS = 5

function TiktokAdsActions({
  status,
  workspaceId,
}: {
  status: ConnectionStatus
  workspaceId: string
}) {
  const t = useTranslations()
  const { connect, isPending } = useConnectTiktokAds(workspaceId)
  return (
    <AdsConnectionButtons
      connect={connect}
      connectLabelKey="actions.connect"
      disconnectAction={disconnectTiktokAdsAction}
      disconnectDescription={t(
        "ads.connections.tiktokAds.disconnectDescription",
      )}
      featureLabel={t(kindKeyOf("tiktokAds", "title"))}
      isConnecting={isPending}
      status={status}
      workspaceId={workspaceId}
    />
  )
}

/** The advertiser accounts the TikTok authorization can use. */
function TiktokAdvertisers({
  advertisers,
}: {
  advertisers: Extract<ConnectionCardItem, { kind: "tiktokAds" }>["advertisers"]
}) {
  const t = useTranslations()
  if (advertisers.length === 0) {
    return null
  }
  const listed = advertisers.slice(0, MAX_LISTED_ADVERTISERS)
  const hidden = advertisers.length - listed.length
  return (
    <ul className="flex flex-col gap-1 text-muted-foreground text-sm">
      {listed.map((advertiser) => (
        <li className="truncate" key={advertiser.advertiserId}>
          {advertiser.name}
        </li>
      ))}
      {hidden > 0 ? (
        <li>{t("ads.connections.tiktokAds.more", { count: hidden })}</li>
      ) : null}
    </ul>
  )
}

/** Only members with `ads` get controls: the Ads-wide connection is managed inline, Google Ads in its own page. */
function ConnectionActions({
  canManage,
  item,
  workspaceId,
}: {
  canManage: boolean
  item: ConnectionCardItem
  workspaceId: string
}) {
  const t = useTranslations()
  if (!canManage) {
    return null
  }
  if (item.kind === "adsWide") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <AdsWideActions status={item.status} workspaceId={workspaceId} />
      </div>
    )
  }
  if (item.kind === "tiktokAds") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <TiktokAdsActions status={item.status} workspaceId={workspaceId} />
      </div>
    )
  }
  return (
    <Link
      className={buttonVariants({ size: "sm", variant: "outline" })}
      href={googleAdsSettingsPath(workspaceId)}
    >
      {t("actions.manage")}
    </Link>
  )
}

function ConnectionCard({
  canManage,
  hasNetworkSource,
  item,
  workspaceId,
}: {
  canManage: boolean
  /** Some connection of this card's network exists (a Click-to-Message one counts for Meta): its sync shows here. */
  hasNetworkSource: boolean
  item: ConnectionCardItem
  workspaceId: string
}) {
  const t = useTranslations()
  const badge = CONNECTION_STATUS_BADGE[item.status]

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle>{t(kindKeyOf(item.kind, "title"))}</CardTitle>
          <StatusBadge tone={badge.tone}>{t(badge.labelKey)}</StatusBadge>
        </div>
        <CardDescription>
          {t(kindKeyOf(item.kind, "description"))}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="truncate font-medium text-sm">{item.label}</p>
          {item.kind === "tiktokAds" ? (
            <TiktokAdvertisers advertisers={item.advertisers} />
          ) : null}
        </div>
        <ConnectionActions
          canManage={canManage}
          item={item}
          workspaceId={workspaceId}
        />
      </CardContent>
      {/* A connection that needs a reconnect keeps its sync state: that is when it matters most. */}
      {hasNetworkSource ? (
        <CardContent>
          <AdsSyncStatus
            canManage={canManage}
            network={item.network}
            workspaceId={workspaceId}
          />
        </CardContent>
      ) : null}
    </Card>
  )
}

/**
 * A network that syncs only through connections listed elsewhere (Meta
 * through Click-to-Message while Meta Ads is hidden and not connected): its
 * sync state and controls get a card of their own.
 */
function NetworkSyncCard({
  canManage,
  network,
  workspaceId,
}: {
  canManage: boolean
  network: ConnectionCardItem["network"]
  workspaceId: string
}) {
  const t = useTranslations()
  return (
    <Card>
      <CardHeader>
        {/* Named after the connections it syncs through, never the hidden network's brand. */}
        <CardTitle>{t("ads.nav.clickToMessage")}</CardTitle>
        <CardDescription>
          {t("ads.connections.sync.networkCard.description")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <AdsSyncStatus
          canManage={canManage}
          network={network}
          workspaceId={workspaceId}
        />
      </CardContent>
    </Card>
  )
}

/** The workspace's Meta Ads and Google Ads connections with their state; members with `ads` connect, reconnect, disconnect or open the Google Ads page. */
export function AdsConnectionsView({
  canManage,
  workspaceId,
}: {
  canManage: boolean
  workspaceId: string
}) {
  const t = useTranslations()
  const statuses = useQuery(
    orpc.adsAPI.listConnectionStatuses.queryOptions({
      input: { workspaceId },
    }),
  )

  // A network syncs through any of its connections: a workspace with only Click-to-Message
  // connections still sees Meta's sync on the Meta Ads card.
  const items = statuses.data?.items ?? []
  const networksWithSource = new Set(
    items
      .filter(
        (item) =>
          item.status === "connected" || item.status === "reconnectRequired",
      )
      .map((item) => item.network),
  )
  const cardItems = items.filter(
    (item): item is ConnectionCardItem => item.kind !== "clickToMessage",
  )
  // A network whose own card is not listed (hidden and not connected) still shows its sync.
  const networksWithCard = new Set(cardItems.map((item) => item.network))
  const networksWithoutCard = [...networksWithSource].filter(
    (network) => !networksWithCard.has(network),
  )

  return (
    <>
      <AdsPageHeader title={t("ads.nav.connections")} />
      {canManage ? null : (
        <p className="text-muted-foreground text-sm">
          {t("ads.connections.askSuperAdmin")}
        </p>
      )}
      {statuses.isPending ? (
        <div aria-busy="true" className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {SKELETON_KEYS.map((key) => (
            <Skeleton className="h-36" key={key} />
          ))}
        </div>
      ) : null}
      {statuses.isError ? (
        <div className="flex items-center gap-3">
          <p className="text-destructive text-sm" role="alert">
            {t("messages.errorLoadingData")}
          </p>
          <Button
            disabled={statuses.isFetching}
            onClick={() => statuses.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {statuses.isFetching ? (
              <Loader2Icon className="animate-spin" />
            ) : null}
            {t("actions.retry")}
          </Button>
        </div>
      ) : null}
      {statuses.data?.unavailableKinds.map((kind) => (
        <div className="flex flex-wrap items-center gap-3" key={kind}>
          <p className="text-destructive text-sm" role="alert">
            {t("ads.connections.unavailable", {
              connection: t(
                kind === "clickToMessage"
                  ? "ads.nav.clickToMessage"
                  : kindKeyOf(kind, "title"),
              ),
            })}
          </p>
          <Button
            disabled={statuses.isFetching}
            onClick={() => statuses.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {statuses.isFetching ? (
              <Loader2Icon className="animate-spin" />
            ) : null}
            {t("actions.retry")}
          </Button>
        </div>
      ))}
      {statuses.data ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {cardItems.map((item) => (
            <ConnectionCard
              canManage={canManage}
              hasNetworkSource={networksWithSource.has(item.network)}
              item={item}
              key={item.kind}
              workspaceId={workspaceId}
            />
          ))}
          {networksWithoutCard.map((network) => (
            <NetworkSyncCard
              canManage={canManage}
              key={network}
              network={network}
              workspaceId={workspaceId}
            />
          ))}
        </div>
      ) : null}
    </>
  )
}
