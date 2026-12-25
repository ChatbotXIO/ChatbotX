"use client"

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@chatbotx.io/ui/components/ui/alert"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { ORPCError } from "@orpc/client"
import { useInfiniteQuery } from "@tanstack/react-query"
import { AlertTriangleIcon, ExternalLinkIcon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import { isAdsReconnectRequired } from "../lib/ads-reconnect-required"

const PAGE_SIZE = 25

// Meta sends `permission_status` lowercase (`authorized`, `unauthorized`,
// `check_status`) although its docs print it uppercase; older answers used
// `PENDING` / `REVOKED`. Compared without case.
const NOT_READY_REASON_KEYS = {
  PENDING: "adsCampaign.partnership.reasons.pending",
  UNAUTHORIZED: "adsCampaign.partnership.reasons.pending",
  CHECK_STATUS: "adsCampaign.partnership.reasons.pending",
  REVOKED: "adsCampaign.partnership.reasons.revoked",
} as const

type NotReadyReasonKey =
  | (typeof NOT_READY_REASON_KEYS)[keyof typeof NOT_READY_REASON_KEYS]
  | "adsCampaign.partnership.reasons.other"

function notReadyReasonKey(
  permissionStatus: string | undefined,
): NotReadyReasonKey {
  const status = permissionStatus?.toUpperCase()
  return status !== undefined && status in NOT_READY_REASON_KEYS
    ? NOT_READY_REASON_KEYS[status as keyof typeof NOT_READY_REASON_KEYS]
    : "adsCampaign.partnership.reasons.other"
}

type Props = {
  workspaceId: string
  integrationId: string
  adAccountId: string
  selectedContentId: string
  onSelect: (contentId: string) => void
  onReconnect: () => void
  isReconnecting: boolean
}

export function PartnershipContentList({
  workspaceId,
  integrationId,
  adAccountId,
  selectedContentId,
  onSelect,
  onReconnect,
  isReconnecting,
}: Props) {
  const t = useTranslations()
  const posts = useInfiniteQuery({
    ...orpc.adsCampaignAPI.listPartnershipContent.infiniteOptions({
      input: (after: string | undefined) => ({
        workspaceId,
        integrationId,
        adAccountId,
        limit: PAGE_SIZE,
        after,
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
    // A refusal is an answer, not a transient failure: do not retry it.
    retry: false,
  })

  if (posts.isPending) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    )
  }

  if (posts.isError) {
    if (isAdsReconnectRequired(posts.error)) {
      return (
        <Alert variant="warning">
          <AlertTriangleIcon />
          <AlertTitle>{t("ads.errors.reconnectRequired")}</AlertTitle>
          <Button
            disabled={isReconnecting}
            onClick={onReconnect}
            size="sm"
            variant="secondary"
          >
            {isReconnecting && <Loader2Icon className="animate-spin" />}
            {t("adsCampaign.box.reconnectCta")}
          </Button>
        </Alert>
      )
    }
    const isBusinessMissing =
      posts.error instanceof ORPCError &&
      posts.error.code === "partnershipBusinessMissing"
    return (
      <Alert variant="warning">
        <AlertTriangleIcon />
        <AlertTitle>
          {isBusinessMissing
            ? t("adsCampaign.partnership.businessMissing")
            : t("adsCampaign.partnership.loadFailed")}
        </AlertTitle>
        {!isBusinessMissing && (
          <AlertDescription>
            <Button
              onClick={() => posts.refetch()}
              size="sm"
              type="button"
              variant="secondary"
            >
              {t("actions.retry")}
            </Button>
          </AlertDescription>
        )}
      </Alert>
    )
  }

  const items = posts.data.pages.flatMap((page) => page.data)
  if (items.length === 0) {
    return (
      <div className="space-y-1 rounded-md border border-dashed p-4">
        <p className="font-medium text-sm">
          {t("adsCampaign.partnership.emptyTitle")}
        </p>
        <p className="text-muted-foreground text-sm">
          {t("adsCampaign.partnership.emptyHint")}
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <ul className="max-h-72 space-y-2 overflow-y-auto">
        {items.map((post) => {
          const isReady = post.isAdReady
          const isSelected = post.contentId === selectedContentId
          return (
            <li className="space-y-1" key={post.contentId}>
              <button
                aria-pressed={isSelected}
                className="flex w-full flex-col gap-1 rounded-md border p-3 text-start transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60 aria-pressed:border-primary aria-pressed:bg-muted"
                disabled={!isReady}
                onClick={() => onSelect(post.contentId)}
                type="button"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="font-medium text-sm">
                    {post.author?.displayName ?? post.contentId}
                  </span>
                  <Badge variant={isReady ? "secondary" : "outline"}>
                    {isReady
                      ? t("adsCampaign.partnership.ready")
                      : t("adsCampaign.partnership.notReady")}
                  </Badge>
                </span>
                {post.caption && (
                  <span className="line-clamp-2 text-muted-foreground text-xs">
                    {post.caption}
                  </span>
                )}
                {!isReady && (
                  <span className="text-muted-foreground text-xs">
                    {t(notReadyReasonKey(post.permissionStatus))}
                  </span>
                )}
              </button>
              {post.permalink && (
                <a
                  className="flex items-center gap-1 px-1 text-primary text-xs underline"
                  href={post.permalink}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <ExternalLinkIcon className="size-3" />
                  {t("adsCampaign.partnership.viewPost")}
                </a>
              )}
            </li>
          )
        })}
      </ul>
      {posts.hasNextPage && (
        <Button
          disabled={posts.isFetchingNextPage}
          onClick={() => posts.fetchNextPage()}
          size="sm"
          type="button"
          variant="outline"
        >
          {posts.isFetchingNextPage && <Loader2Icon className="animate-spin" />}
          {t("adsCampaign.partnership.loadMore")}
        </Button>
      )}
    </div>
  )
}
