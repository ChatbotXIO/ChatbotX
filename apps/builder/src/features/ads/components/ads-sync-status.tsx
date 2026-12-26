"use client"

import type { SyncHealth } from "@chatbotx.io/business/ads-sync/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useEffect, useReducer, useState } from "react"
import { toast } from "sonner"
import { useNow } from "@/hooks/use-now"
import { orpc } from "@/lib/orpc/query"
import {
  DISCOVERY_FAILURE_KEY_BY_CATEGORY,
  ERROR_KEY_BY_CATEGORY,
  errorCodeOf,
  NETWORK_OFF_KEY_BY_STATUS,
  PASS_KEY_BY_STATUS,
  refusalKeyOf,
  retryAfterSecondsOf,
} from "../lib/sync-status-copy"

type SyncAccount = SyncHealth["accounts"][number]
type SyncNetwork = SyncAccount["network"]
type NetworkStatus = SyncHealth["networkStatuses"][number]

const SECONDS_PER_MINUTE = 60
/** While a pass is queued or running the health is read every few seconds; idle, slowly, so a delay shows without a click. */
const ACTIVE_POLL_MS = 5000
const IDLE_POLL_MS = 60_000
/** Accounts listed before "Show all": the sync has no account cap, a card must stay short. */
const VISIBLE_ACCOUNT_LIMIT = 5
/** Accounts the card lists: the ones that sync or should (a lost one is shown so it can be reconnected). */
const LISTED_LIFECYCLES: ReadonlySet<SyncAccount["lifecycle"]> = new Set([
  "active",
  "accessLost",
])

/** Accounts a page of the full list ("Show all" past `getSyncHealth`'s cap) reads at once. */
const ACCOUNTS_PAGE_SIZE = 100

/** The summary and every page of the full list read the same rows: both are read again after a change. */
const invalidateSyncHealth = (queryClient: QueryClient) =>
  Promise.all([
    queryClient.invalidateQueries({
      queryKey: orpc.adsAPI.getSyncHealth.key(),
    }),
    queryClient.invalidateQueries({
      queryKey: orpc.adsAPI.listSyncHealthAccounts.key(),
    }),
  ])

/** True until `iso` (a server time), re-rendering the moment it passes, timed from the current clock whenever `iso` changes. */
function useIsBefore(iso: string | null): boolean {
  const untilMs = iso ? Date.parse(iso) : 0
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    const remainingMs = untilMs - Date.now()
    if (remainingMs <= 0) {
      return
    }
    const timer = setTimeout(rerender, remainingMs + 50)
    return () => clearTimeout(timer)
  }, [untilMs])
  return untilMs > Date.now()
}

const toMinutes = (seconds: number) =>
  Math.max(1, Math.ceil(seconds / SECONDS_PER_MINUTE))

/**
 * Relative times from the minute ticker: `since` a moment that passed never
 * reads as the future (the server's clock may be a little ahead), `until` a
 * coming one never reads as the past.
 */
function useRelativeTime() {
  const format = useFormatter()
  const clockMs = useNow()
  return {
    since: (iso: string) => {
      const at = Date.parse(iso)
      return format.relativeTime(new Date(at), new Date(Math.max(clockMs, at)))
    },
    until: (iso: string) => {
      const at = Date.parse(iso)
      return format.relativeTime(new Date(at), new Date(Math.min(clockMs, at)))
    },
  }
}

/** The account's current state in one or two short lines: what runs, why it waits, what failed. */
function AccountStateLines({ account }: { account: SyncAccount }) {
  const t = useTranslations()
  const format = useFormatter()
  const relativeTime = useRelativeTime()
  const lines: {
    key: string
    text: string
    tone: "muted" | "warning" | "error"
  }[] = []
  if (account.lifecycle === "accessLost") {
    lines.push({
      key: "accessLost",
      text: t("ads.connections.sync.accessLost"),
      tone: "error",
    })
  }
  const passKey = PASS_KEY_BY_STATUS[account.passStatus]
  if (passKey) {
    lines.push({
      key: "pass",
      text: t(passKey, {
        time: account.nextSyncAt
          ? format.dateTime(new Date(account.nextSyncAt), {
              hour: "numeric",
              minute: "2-digit",
            })
          : "",
      }),
      tone: "muted",
    })
  }
  if (account.waitReason) {
    lines.push({
      key: "wait",
      text: t(`ads.connections.sync.wait.${account.waitReason}`),
      tone: "muted",
    })
  }
  if (account.health === "delayed") {
    lines.push({
      key: "delayed",
      text: t("ads.connections.sync.delayed"),
      tone: "warning",
    })
  }
  // The last pass's failure stays visible when a delay is shown over it.
  if (account.lastErrorCategory && account.lastErrorCategory !== "throttled") {
    lines.push({
      key: "error",
      text: t(
        `ads.connections.sync.error.${ERROR_KEY_BY_CATEGORY[account.lastErrorCategory] ?? "other"}`,
      ),
      tone: "error",
    })
  }
  return (
    <>
      <span className="text-muted-foreground text-xs">
        {account.lastSyncedAt
          ? t("ads.connections.sync.lastSynced", {
              time: relativeTime.since(account.lastSyncedAt),
            })
          : t("ads.connections.sync.neverSynced")}
      </span>
      {lines.map((line) => (
        <span
          className={
            {
              muted: "text-muted-foreground text-xs",
              warning: "text-amber-700 text-xs dark:text-amber-400",
              error: "text-destructive text-xs",
            }[line.tone]
          }
          key={line.key}
        >
          {line.text}
        </span>
      ))}
    </>
  )
}

/** The account name, cut to one line with the full name (and id) in a tooltip. */
function AccountName({ account }: { account: SyncAccount }) {
  const label = account.name ?? account.adAccountId
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            className="min-w-0 truncate rounded-sm text-left font-medium focus-visible:outline-2 focus-visible:outline-ring"
            type="button"
          />
        }
      >
        {label}
      </TooltipTrigger>
      <TooltipContent className="max-w-xs break-words">
        {account.name
          ? `${account.name} (${account.adAccountId})`
          : account.adAccountId}
      </TooltipContent>
    </Tooltip>
  )
}

function SyncAccountLine({
  account,
  canManage,
  onQueued,
  workspaceId,
}: {
  account: SyncAccount
  canManage: boolean
  onQueued: () => void
  workspaceId: string
}) {
  const t = useTranslations()
  const relativeTime = useRelativeTime()
  const queryClient = useQueryClient()
  const isCoolingDown = useIsBefore(account.nextAllowedSyncAt)
  const refreshHealth = () => invalidateSyncHealth(queryClient)
  const syncMutation = useMutation(
    orpc.adsAPI.syncAdAccount.mutationOptions({
      onSuccess: () => {
        // Accepted is not started: the pass waits in the queue first.
        toast.success(t("ads.connections.sync.queued"))
        onQueued()
        refreshHealth()
      },
      onError: (error) => {
        const code = errorCodeOf(error)
        if (code === "adsSyncInProgress") {
          toast.info(t("ads.connections.sync.inProgress"))
          onQueued()
          refreshHealth()
          return
        }
        if (code === "adsSyncCooldown") {
          // The server holds the cooldown: the health read shows it.
          toast.error(
            t("ads.connections.sync.cooldown", {
              minutes: toMinutes(retryAfterSecondsOf(error) ?? 0),
            }),
          )
          refreshHealth()
          return
        }
        toast.error(t(refusalKeyOf(error) ?? "ads.connections.sync.failed"))
      },
    }),
  )
  const isBusy =
    syncMutation.isPending || account.pending || account.health === "syncing"
  // Only an account the sync runs for: a lost one needs a reconnect, one waiting for budget gets a turn on its own.
  const canRequest =
    account.lifecycle === "active" && account.cadenceMinutes !== null

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <div className="flex min-w-0 flex-1 flex-col">
        <AccountName account={account} />
        <AccountStateLines account={account} />
        {isCoolingDown && account.nextAllowedSyncAt && !isBusy ? (
          <span className="text-muted-foreground text-xs">
            {t("ads.connections.sync.availableIn", {
              time: relativeTime.until(account.nextAllowedSyncAt),
            })}
          </span>
        ) : null}
      </div>
      {canManage && canRequest ? (
        <Button
          disabled={isBusy || isCoolingDown}
          onClick={() =>
            syncMutation.mutate({
              workspaceId,
              network: account.network,
              adAccountId: account.adAccountId,
            })
          }
          size="sm"
          type="button"
          variant="outline"
        >
          {isBusy ? <Loader2Icon className="animate-spin" /> : null}
          {t("ads.connections.sync.syncNow")}
        </Button>
      ) : null}
    </li>
  )
}

/** "Check for ad accounts": lists the workspace's accounts again, with the server's cooldown. */
function RediscoverButton({
  className,
  nextAllowedAt,
  workspaceId,
}: {
  className?: string
  nextAllowedAt: string | null
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const isCoolingDown = useIsBefore(nextAllowedAt)
  const rediscoverMutation = useMutation(
    orpc.adsAPI.rediscoverAdAccounts.mutationOptions({
      onSuccess: () => {
        toast.success(t("ads.connections.sync.rediscover.queued"))
        invalidateSyncHealth(queryClient)
      },
      onError: (error) => {
        if (errorCodeOf(error) === "adsRediscoveryCooldown") {
          toast.error(
            t("ads.connections.sync.rediscover.cooldown", {
              minutes: toMinutes(retryAfterSecondsOf(error) ?? 0),
            }),
          )
          return
        }
        toast.error(
          t(refusalKeyOf(error) ?? "ads.connections.sync.rediscover.failed"),
        )
      },
    }),
  )
  return (
    <Button
      className={className}
      disabled={rediscoverMutation.isPending || isCoolingDown}
      onClick={() => rediscoverMutation.mutate({ workspaceId })}
      size="sm"
      type="button"
      variant="ghost"
    >
      {rediscoverMutation.isPending ? (
        <Loader2Icon className="animate-spin" />
      ) : null}
      {t("ads.connections.sync.rediscover.action")}
    </Button>
  )
}

/** The network's account listing: running, failed (why, next try) or not done yet. Nothing when it went fine. */
function DiscoveryLine({
  discovery,
  hasAccounts,
}: {
  discovery: NetworkStatus["discovery"]
  hasAccounts: boolean
}) {
  const t = useTranslations()
  const relativeTime = useRelativeTime()
  if (discovery.status === "discovering") {
    return (
      <p className="text-muted-foreground text-xs">
        {t("ads.connections.sync.network.discovering")}
      </p>
    )
  }
  if (discovery.status === "failed" && discovery.lastErrorCategory) {
    // A postponed listing says whose gate held it, the way an account does.
    const reasonKey = discovery.waitReason
      ? `ads.connections.sync.wait.${discovery.waitReason}`
      : `ads.connections.sync.network.discoveryFailed.${DISCOVERY_FAILURE_KEY_BY_CATEGORY[discovery.lastErrorCategory] ?? "other"}`
    return (
      <p
        className={
          discovery.waitReason
            ? "text-muted-foreground text-xs"
            : "text-destructive text-xs"
        }
      >
        {t(reasonKey)}
        {discovery.nextAttemptAt
          ? ` ${t("ads.connections.sync.network.nextTry", {
              time: relativeTime.until(discovery.nextAttemptAt),
            })}`
          : null}
      </p>
    )
  }
  if (hasAccounts) {
    return null
  }
  return (
    <p className="text-muted-foreground text-xs">
      {t(
        discovery.status === "notStarted"
          ? "ads.connections.sync.network.notDiscovered"
          : "ads.connections.sync.network.noAccounts",
      )}
    </p>
  )
}

const SKELETON_KEYS = ["a", "b"] as const

/**
 * Every account of a network, a page at a time (`ads.listSyncHealthAccounts`):
 * what "Show all" lists when the network has more accounts than the summary
 * read returns.
 */
function AllSyncAccounts({
  canManage,
  network,
  onQueued,
  workspaceId,
}: {
  canManage: boolean
  network: SyncNetwork
  onQueued: () => void
  workspaceId: string
}) {
  const t = useTranslations()
  const pagesQuery = useInfiniteQuery({
    ...orpc.adsAPI.listSyncHealthAccounts.infiniteOptions({
      input: (cursor: string | undefined) => ({
        workspaceId,
        network,
        limit: ACCOUNTS_PAGE_SIZE,
        cursor,
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
    // Polled like the summary: a pass started from this list shows its progress here.
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.accounts.some((account) => account.pending),
      )
        ? ACTIVE_POLL_MS
        : IDLE_POLL_MS,
  })
  if (pagesQuery.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-2">
        {SKELETON_KEYS.map((key) => (
          <Skeleton className="h-8" key={key} />
        ))}
      </div>
    )
  }
  if (pagesQuery.isError) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-destructive text-xs" role="alert">
          {t("ads.connections.sync.loadFailed")}
        </p>
        <Button
          disabled={pagesQuery.isFetching}
          onClick={() => pagesQuery.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          {pagesQuery.isFetching ? (
            <Loader2Icon className="animate-spin" />
          ) : null}
          {t("actions.retry")}
        </Button>
      </div>
    )
  }
  const accounts = pagesQuery.data.pages
    .flatMap((page) => page.accounts)
    .filter((account) => LISTED_LIFECYCLES.has(account.lifecycle))
  return (
    <>
      {accounts.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {accounts.map((account) => (
            <SyncAccountLine
              account={account}
              canManage={canManage}
              key={account.adAccountId}
              onQueued={onQueued}
              workspaceId={workspaceId}
            />
          ))}
        </ul>
      ) : null}
      {pagesQuery.hasNextPage ? (
        <Button
          className="self-start"
          disabled={pagesQuery.isFetchingNextPage}
          onClick={() => pagesQuery.fetchNextPage()}
          size="sm"
          type="button"
          variant="outline"
        >
          {pagesQuery.isFetchingNextPage ? (
            <Loader2Icon className="animate-spin" />
          ) : null}
          {t("actions.loadMore")}
        </Button>
      ) : null}
    </>
  )
}

/**
 * The sync of one network on its connection card: why it does not run (switched
 * off, no credential), its account listing (running, failed, not done), then
 * each account with when it was last synced, what it waits for and "Sync now".
 * The health is read again every few seconds while a pass is queued or running
 * and every minute otherwise.
 */
export function AdsSyncStatus({
  canManage,
  network,
  workspaceId,
}: {
  canManage: boolean
  network: SyncNetwork
  workspaceId: string
}) {
  const t = useTranslations()
  const [isExpanded, setIsExpanded] = useState(false)
  const [pollActiveUntilMs, setPollActiveUntilMs] = useState(0)
  const syncHealthQuery = useQuery({
    ...orpc.adsAPI.getSyncHealth.queryOptions({ input: { workspaceId } }),
    refetchInterval: (query) =>
      query.state.data?.accounts.some((account) => account.pending) ||
      query.state.data?.networkStatuses.some(
        (entry) => entry.discovery.status === "discovering",
      ) ||
      pollActiveUntilMs > Date.now()
        ? ACTIVE_POLL_MS
        : IDLE_POLL_MS,
  })
  if (syncHealthQuery.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-2">
        {SKELETON_KEYS.map((key) => (
          <Skeleton className="h-8" key={key} />
        ))}
      </div>
    )
  }
  if (syncHealthQuery.isError) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-destructive text-xs" role="alert">
          {t("ads.connections.sync.loadFailed")}
        </p>
        <Button
          disabled={syncHealthQuery.isFetching}
          onClick={() => syncHealthQuery.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          {syncHealthQuery.isFetching ? (
            <Loader2Icon className="animate-spin" />
          ) : null}
          {t("actions.retry")}
        </Button>
      </div>
    )
  }
  const health = syncHealthQuery.data
  const networkStatus = health.networkStatuses.find(
    (entry) => entry.network === network,
  )
  if (!networkStatus) {
    return null
  }
  const offKey = NETWORK_OFF_KEY_BY_STATUS[networkStatus.syncStatus]
  if (offKey) {
    return <p className="text-muted-foreground text-xs">{t(offKey)}</p>
  }
  const accounts = health.accounts.filter(
    (account) =>
      account.network === network && LISTED_LIFECYCLES.has(account.lifecycle),
  )
  // Past the summary's cap, "Show all" pages through the full list instead.
  const isFullListShown = isExpanded && networkStatus.accountsTruncated
  const visibleAccounts = isExpanded
    ? accounts
    : accounts.slice(0, VISIBLE_ACCOUNT_LIMIT)
  const onQueued = () => setPollActiveUntilMs(Date.now() + 2 * 60_000)
  const getShowAllLabel = (): string => {
    if (isExpanded) {
      return t("ads.connections.sync.showLess")
    }
    // The summary holds only the first accounts of a truncated network: no total to show.
    return networkStatus.accountsTruncated
      ? t("ads.connections.sync.showAllAccounts")
      : t("ads.connections.sync.showAll", { count: accounts.length })
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DiscoveryLine
          discovery={networkStatus.discovery}
          hasAccounts={accounts.length > 0}
        />
        {canManage ? (
          <RediscoverButton
            className="ml-auto"
            nextAllowedAt={health.nextAllowedRediscoveryAt}
            workspaceId={workspaceId}
          />
        ) : null}
      </div>
      {isFullListShown ? (
        <AllSyncAccounts
          canManage={canManage}
          network={network}
          onQueued={onQueued}
          workspaceId={workspaceId}
        />
      ) : null}
      {!isFullListShown && visibleAccounts.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {visibleAccounts.map((account) => (
            <SyncAccountLine
              account={account}
              canManage={canManage}
              key={account.adAccountId}
              onQueued={onQueued}
              workspaceId={workspaceId}
            />
          ))}
        </ul>
      ) : null}
      {accounts.length > VISIBLE_ACCOUNT_LIMIT ||
      networkStatus.accountsTruncated ? (
        <Button
          className="self-start"
          onClick={() => setIsExpanded((expanded) => !expanded)}
          size="sm"
          type="button"
          variant="link"
        >
          {getShowAllLabel()}
        </Button>
      ) : null}
    </div>
  )
}
