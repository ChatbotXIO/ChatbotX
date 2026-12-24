"use client"

import type { ChannelHealth } from "@chatbotx.io/business"
import type { ChannelType } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  DatabaseIcon,
  ExternalLinkIcon,
  RadioTowerIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  WifiOffIcon,
} from "lucide-react"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { toast } from "sonner"
import { useNow } from "@/hooks/use-now"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateInboxes } from "../../provider/inbox-hook"
import { InboxPageAvatar } from "../inbox-page-avatar"
import { ChannelHealthBoundary } from "./channel-health-boundary"
import { HealthCheckRow, HealthFactTile } from "./health-item-row"

type ChannelHealthPanelProps = {
  workspaceId: string
  inboxId: string
}

/**
 * The inbox's channel health: who the account is, the checks that can break
 * delivery (token, webhook, quality), then plain facts. Shared by the channel
 * settings sheet and the Messenger / Instagram Health tab. A field the channel
 * could not be read for shows "—"; a render failure shows a notice, never a
 * broken tab.
 */
export function ChannelHealthPanel(props: ChannelHealthPanelProps) {
  return (
    <ChannelHealthBoundary fallback={<LoadFailed />}>
      <ChannelHealthContent {...props} />
    </ChannelHealthBoundary>
  )
}

function ChannelHealthContent({
  workspaceId,
  inboxId,
}: ChannelHealthPanelProps) {
  const t = useTranslations("channelHealth")
  const router = useRouter()
  const queryClient = useQueryClient()
  const invalidateInboxes = useInvalidateInboxes()
  const input = { workspaceId, inboxId }
  const healthQuery = orpc.inboxesAPI.getInboxHealthAuthenticatedAPI
  const { data, isPending, isError, refetch, isRefetching } = useQuery({
    ...healthQuery.queryOptions({ input }),
    // The server caches the channel read; the contact total it adds is fresh
    // on every call, so reopening the panel always asks the server again.
    staleTime: 0,
  })

  const refresh = useMutation(
    orpc.inboxesAPI.refreshInboxInfoAuthenticatedAPI.mutationOptions({
      onSuccess: async (fresh) => {
        const queryKey = healthQuery.queryKey({ input })
        await queryClient.cancelQueries({ queryKey })
        queryClient.setQueryData(queryKey, fresh)
        // The refresh may rename the inbox: client inbox lists and the
        // server-rendered settings table both show its name.
        await invalidateInboxes()
        router.refresh()
        toast.success(t("refreshed"))
      },
      onError: () => {
        toast.error(t("refreshFailed"))
      },
    }),
  )

  if (isPending) {
    return <ChannelHealthSkeleton />
  }
  if (isError) {
    return <LoadFailed isRetrying={isRefetching} onRetry={() => refetch()} />
  }

  const checks = data.items.filter((entry) => entry.status !== null)
  const facts = data.items.filter((entry) => entry.status === null)

  // Container query: checks and details go two per row once the panel has a
  // page's width (Messenger / Instagram tab), one per row in the narrow
  // settings sheet.
  return (
    <div className="@container flex flex-col gap-8">
      <AccountHeader
        health={data}
        isRefreshing={refresh.isPending}
        onRefresh={() => refresh.mutate(input)}
      />
      <HealthNotice health={data} />

      {checks.length > 0 ? (
        <section aria-labelledby="channel-health-checks">
          <h3
            className="mb-3 font-medium text-muted-foreground text-xs uppercase tracking-wider"
            id="channel-health-checks"
          >
            {t("sections.checks")}
          </h3>
          <ul className="grid @3xl:grid-cols-2 items-start gap-4">
            {checks.map((entry) => (
              <HealthCheckRow entry={entry} key={entry.key} />
            ))}
          </ul>
        </section>
      ) : null}

      {facts.length > 0 ? (
        <section aria-labelledby="channel-health-details">
          <h3
            className="mb-3 font-medium text-muted-foreground text-xs uppercase tracking-wider"
            id="channel-health-details"
          >
            {t("sections.details")}
          </h3>
          <dl className="grid @3xl:grid-cols-2 items-start gap-4">
            {facts.map((entry) => (
              <HealthFactTile entry={entry} key={entry.key} />
            ))}
          </dl>
        </section>
      ) : null}
    </div>
  )
}

function AccountHeader({
  health,
  isRefreshing,
  onRefresh,
}: {
  health: ChannelHealth
  isRefreshing: boolean
  onRefresh: () => void
}) {
  const t = useTranslations("channelHealth")
  const format = useFormatter()
  const now = useNow()
  const { account } = health
  const SourceIcon = health.source === "live" ? RadioTowerIcon : DatabaseIcon

  return (
    <header className="relative overflow-hidden rounded-xl border bg-gradient-to-br from-muted/60 via-background to-background p-4">
      <div className="flex items-start gap-3">
        <InboxPageAvatar
          avatar={account.avatarUrl}
          channel={health.channel as ChannelType}
          className="size-12"
        />
        <div className="min-w-0 flex-1">
          <h3 className="break-words font-semibold text-base">
            {account.name}
          </h3>
          {account.username ? (
            <p className="break-words text-muted-foreground text-sm">
              @{account.username}
            </p>
          ) : null}
          {account.externalId ? (
            <p className="mt-1 break-all font-mono text-muted-foreground text-xs">
              {t("account.externalId")}: {account.externalId}
            </p>
          ) : null}
        </div>
        {account.profileUrl ? (
          <a
            aria-label={t("account.openProfile")}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            href={account.profileUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            <ExternalLinkIcon className="size-4" />
          </a>
        ) : null}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
          <SourceIcon aria-hidden className="size-3.5" />
          {t(`source.${health.source}`)}
          <span aria-hidden>·</span>
          {t("checkedAt", {
            time: format.relativeTime(new Date(health.checkedAt), now),
          })}
        </span>
        {/* Only a live channel has anything new to read. */}
        {health.source === "live" ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  disabled={isRefreshing}
                  onClick={onRefresh}
                  size="sm"
                  variant="outline"
                />
              }
            >
              <RefreshCwIcon
                aria-hidden
                className={cn("size-3.5", isRefreshing && "animate-spin")}
              />
              {isRefreshing ? t("refreshing") : t("refresh")}
            </TooltipTrigger>
            <TooltipContent>
              <p className="max-w-xs">{t("refreshHint")}</p>
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </header>
  )
}

/** Why the live read failed, or that only stored data exists. */
function HealthNotice({ health }: { health: ChannelHealth }) {
  const t = useTranslations("channelHealth")
  if (health.error) {
    const isAuth = health.error.type === "authorization"
    const Icon = isAuth ? ShieldAlertIcon : WifiOffIcon
    return (
      <div
        className={cn(
          "flex gap-2.5 rounded-lg border px-3 py-2.5 text-sm",
          isAuth
            ? "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
            : "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
        )}
        role="alert"
      >
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0">
          <p>{t(`error.${health.error.type}`)}</p>
          <p className="mt-0.5 break-words text-xs opacity-80">
            {health.error.message}
          </p>
        </div>
      </div>
    )
  }
  if (health.source === "database") {
    return (
      <p className="rounded-lg bg-muted/50 px-3 py-2 text-muted-foreground text-xs">
        {t("databaseOnly")}
      </p>
    )
  }
  return null
}

function LoadFailed({
  onRetry,
  isRetrying = false,
}: {
  onRetry?: () => void
  isRetrying?: boolean
}) {
  const t = useTranslations()
  return (
    <div
      className="flex flex-col items-start gap-3 rounded-lg border border-dashed px-4 py-5"
      role="alert"
    >
      <p className="text-muted-foreground text-sm">
        {t("channelHealth.loadFailed")}
      </p>
      {onRetry ? (
        <Button
          disabled={isRetrying}
          onClick={onRetry}
          size="sm"
          variant="outline"
        >
          <RefreshCwIcon
            aria-hidden
            className={cn("size-3.5", isRetrying && "animate-spin")}
          />
          {t("actions.retry")}
        </Button>
      ) : null}
    </div>
  )
}

function ChannelHealthSkeleton() {
  return (
    <div className="flex flex-col gap-5">
      <Skeleton className="h-32 w-full rounded-xl" />
      <div className="flex flex-col gap-3">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
      </div>
    </div>
  )
}
