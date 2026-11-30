"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useQuery } from "@tanstack/react-query"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import { orpc } from "@/lib/orpc/query"
import { usePublishDestinationsRealtimeSync } from "../hooks/use-publish-destinations-realtime-sync"
import { useRecheckPublishPermissions } from "../hooks/use-recheck-publish-permissions"
import { isNetworkShown, toInboxNetworkGroups } from "../lib/connections"
import {
  ConnectLoadError,
  ConnectNetworkSection,
} from "./connect-network-section"
import { ConnectResultBanner } from "./connect-result-banner"
import { TikTokPublishingCard } from "./tiktok-publishing-card"

/**
 * The Posts Connect tab: Facebook, Instagram, Threads and TikTok, each with its
 * inboxes (whether it can publish, or its connection state) and Connect. Only a
 * super admin connects or reconnects; a blocked workspace is read-only.
 * The connection states are an extra: when they cannot be read, the publishing
 * rows still show.
 */
export const ConnectView = ({
  canManage,
  connectableProviders,
  creatableProviders,
  readOnly,
  workspaceId,
}: {
  canManage: boolean
  connectableProviders: SocialProvider[]
  /** The networks whose channel the channel-visibility policy still lets this workspace create. */
  creatableProviders: SocialProvider[]
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const destinations = usePublishDestinations(workspaceId)
  const connections = useQuery(
    orpc.channelPostManagementAPIs.privateListChannelPostConnectionsAPI.queryOptions(
      { input: { workspaceId } },
    ),
  )
  const canConnect = (provider: SocialProvider) =>
    canManage && !readOnly && creatableProviders.includes(provider)
  const groups = toInboxNetworkGroups(
    destinations.data?.items ?? [],
    connections.data?.items,
  ).filter((group) => isNetworkShown(group, canConnect(group.provider)))
  // The networks are drawn only once both reads settled: before that an empty
  // list is unknown, not empty.
  const isSettled = destinations.isSuccess && !connections.isPending
  // Threads documents no way to read granted permissions: nothing to ask for.
  const recheckIds = groups
    .filter((group) => group.provider !== "threads")
    .flatMap((group) => group.destinations.map((destination) => destination.id))
  usePublishDestinationsRealtimeSync()
  useRecheckPublishPermissions({
    destinationIds: recheckIds,
    enabled: !readOnly,
    workspaceId,
  })

  return (
    <div className="space-y-4">
      <h1 className="sr-only">{t("posts.connect.title")}</h1>
      <ConnectResultBanner />

      {destinations.isPending || connections.isPending ? (
        <ul aria-hidden="true" className="space-y-4">
          {[0, 1].map((index) => (
            <li key={index}>
              <Skeleton className="h-32 w-full rounded-2xl" />
            </li>
          ))}
        </ul>
      ) : null}
      {destinations.isError ? (
        <ConnectLoadError onRetry={() => destinations.refetch()} />
      ) : null}
      {isSettled && groups.length === 0 ? (
        <div className="space-y-3 rounded-2xl border border-dashed p-6 text-center">
          <p className="text-muted-foreground text-sm">
            {t("posts.connect.emptyTitle")}
          </p>
          <Link
            className="font-medium text-primary text-sm underline-offset-4 hover:underline focus-visible:underline"
            href={`/space/${workspaceId}/settings/channels`}
          >
            {t("posts.connect.emptyAction")}
          </Link>
        </div>
      ) : null}
      {(isSettled ? groups : []).map((group) => (
        <ConnectNetworkSection
          canConnect={canConnect(group.provider)}
          canManage={canManage}
          group={group}
          key={group.provider}
          onRetryConnections={
            connections.isError ? () => connections.refetch() : undefined
          }
          readOnly={readOnly}
          workspaceId={workspaceId}
        />
      ))}

      <TikTokPublishingCard
        canManage={canManage}
        connectable={connectableProviders.includes("tiktok")}
        readOnly={readOnly}
        workspaceId={workspaceId}
      />
    </div>
  )
}
