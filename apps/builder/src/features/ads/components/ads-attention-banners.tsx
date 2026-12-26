"use client"

import { ATTENTION_LIST_MAX_LIMIT } from "@chatbotx.io/business/ads-attention/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useQueries } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { NoticeAlert } from "@/components/notice-alert"
import { orpc } from "@/lib/orpc/query"
import { NETWORK_LABELS } from "../lib/ads-time-report"
import {
  type AccountBanner,
  attentionReasonKey,
  BANNER_KINDS,
  groupAccountBanners,
} from "../lib/attention-copy"
import { AdsAttentionActions } from "./ads-attention-actions"

/** Items open and close as the writers see the networks: read again every minute while the page is open. */
const POLL_MS = 60_000
/** Banners shown before "Show more": a page must stay usable with many broken accounts. */
const VISIBLE_BANNER_LIMIT = 3
/** Hidden banners are remembered per browser; the oldest are forgotten past this many. */
const MAX_REMEMBERED_DISMISSALS = 200
const dismissStorageKey = (workspaceId: string) =>
  `chatbotx:ads-attention-dismissed:${workspaceId}`

const readDismissed = (workspaceId: string): string[] => {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(dismissStorageKey(workspaceId)) ?? "[]",
    )
    return Array.isArray(stored)
      ? stored.filter((entry): entry is string => typeof entry === "string")
      : []
  } catch {
    // Private windows and blocked site data: hidden banners show again, nothing breaks.
    return []
  }
}

function AccountBannerAlert({
  banner,
  onDismiss,
  reconnectHref,
}: {
  banner: AccountBanner
  onDismiss: (() => void) | undefined
  reconnectHref: string | null
}) {
  const t = useTranslations()
  const reasonKeys = [...new Set(banner.items.map(attentionReasonKey))]
  return (
    <NoticeAlert
      actions={
        <AdsAttentionActions
          items={banner.items}
          reconnectHref={reconnectHref}
        />
      }
      dismissLabel={t("ads.attention.banner.dismiss")}
      onDismiss={onDismiss}
      title={`${NETWORK_LABELS[banner.network]} · ${banner.adAccountName ?? banner.adAccountId}`}
      tone={banner.isDismissable ? "warning" : "destructive"}
    >
      {reasonKeys.map((key) => (
        <p key={key}>{t(key)}</p>
      ))}
    </NoticeAlert>
  )
}

/**
 * One banner per ad account with an open account-level problem (reconnect,
 * unavailable, payment, billing), read with one `ads.listAttention` call per
 * kind so a failed read never hides what the others found. Reconnect and
 * unavailable cannot be hidden; a hidden billing banner comes back when a new
 * problem opens. Nothing while loading or when no account has a problem.
 */
export function AdsAttentionBanners({
  reconnectHref,
  workspaceId,
}: {
  /** Null hides "Reconnect" (a member who cannot manage Ads, or the Connections page itself). */
  reconnectHref: string | null
  workspaceId: string
}) {
  const t = useTranslations()
  const [dismissed, setDismissed] = useState<string[]>([])
  const [isExpanded, setIsExpanded] = useState(false)
  // Read after mount, so the server and the first client render agree.
  useEffect(() => {
    setDismissed(readDismissed(workspaceId))
  }, [workspaceId])
  const kindQueries = useQueries({
    queries: BANNER_KINDS.map((kind) => ({
      ...orpc.adsAPI.listAttention.queryOptions({
        input: { workspaceId, kind, limit: ATTENTION_LIST_MAX_LIMIT },
      }),
      refetchInterval: POLL_MS,
    })),
  })
  const failedQueries = kindQueries.filter((query) => query.isError)
  const banners = groupAccountBanners(
    kindQueries.flatMap((query) => query.data?.data ?? []),
  ).filter(
    (banner) =>
      !(banner.isDismissable && dismissed.includes(banner.dismissKey)),
  )
  const visibleBanners = isExpanded
    ? banners
    : banners.slice(0, VISIBLE_BANNER_LIMIT)
  const hiddenCount = banners.length - visibleBanners.length
  if (banners.length === 0 && failedQueries.length === 0) {
    return null
  }
  const dismiss = (banner: AccountBanner) => {
    const next = [...dismissed, banner.dismissKey].slice(
      -MAX_REMEMBERED_DISMISSALS,
    )
    setDismissed(next)
    try {
      window.localStorage.setItem(
        dismissStorageKey(workspaceId),
        JSON.stringify(next),
      )
    } catch {
      // Not remembered across reloads; hidden for now.
    }
  }
  const isRetrying = failedQueries.some((query) => query.isFetching)
  return (
    <section
      aria-label={t("ads.attention.title")}
      className="flex flex-col gap-2"
    >
      {visibleBanners.map((banner) => (
        <AccountBannerAlert
          banner={banner}
          key={banner.key}
          onDismiss={banner.isDismissable ? () => dismiss(banner) : undefined}
          reconnectHref={reconnectHref}
        />
      ))}
      {hiddenCount > 0 || isExpanded ? (
        <Button
          className="self-start px-0"
          onClick={() => setIsExpanded((expanded) => !expanded)}
          size="sm"
          type="button"
          variant="link"
        >
          {isExpanded
            ? t("ads.attention.showLess")
            : t("ads.attention.banner.showMore", { count: hiddenCount })}
        </Button>
      ) : null}
      {failedQueries.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-destructive text-sm" role="alert">
            {t("ads.attention.banner.loadFailed")}
          </p>
          <Button
            disabled={isRetrying}
            onClick={() => {
              for (const query of failedQueries) {
                query.refetch()
              }
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {isRetrying ? <Loader2Icon className="animate-spin" /> : null}
            {t("actions.retry")}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
