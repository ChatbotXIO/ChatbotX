"use client"

import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useQuery } from "@tanstack/react-query"
import Image from "next/image"
import { useTranslations } from "next-intl"
import { formatPostTitle } from "@/features/channel-posts/lib/post-title"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"

/**
 * The post a `sendChannelPost` step points at. Each surface (editor, viewer)
 * reads it once and hands the result to whatever shows it.
 */
export function usePickedChannelPost(channelPostId: string) {
  const workspaceId = useWorkspaceId()
  return useQuery({
    ...orpc.channelPostManagementAPIs.privateGetPickerChannelPostAPI.queryOptions(
      { input: { id: channelPostId, workspaceId } },
    ),
    enabled: channelPostId !== "" && Boolean(workspaceId),
    retry: false,
  })
}

type PickedChannelPost = ReturnType<typeof usePickedChannelPost>

type ChannelPostSummaryProps = {
  channelPostId: string
  post: PickedChannelPost
}

/**
 * The picked post of a `sendChannelPost` step: thumbnail, first caption line
 * and the inbox it belongs to. A post that is gone (removed on the channel, or
 * not found in this workspace) is said so instead of left blank.
 */
export function ChannelPostSummary({
  channelPostId,
  post,
}: ChannelPostSummaryProps) {
  const t = useTranslations()

  if (channelPostId === "") {
    return (
      <span className="text-muted-foreground text-xs">
        {t("flows.sendChannelPost.select")}
      </span>
    )
  }
  if (post.isPending) {
    return <Skeleton className="h-12 w-full" />
  }
  if (post.isError || !post.data) {
    return (
      <span className="text-destructive text-xs" role="alert">
        {t("flows.sendChannelPost.unavailable")}
      </span>
    )
  }
  const { inboxName, thumbnailUrl } = post.data

  return (
    <span className="flex w-full items-center gap-2 text-start">
      {thumbnailUrl ? (
        <Image
          alt=""
          className="size-12 shrink-0 rounded object-cover"
          height={48}
          src={thumbnailUrl}
          width={48}
        />
      ) : (
        <span className="size-12 shrink-0 rounded bg-muted" />
      )}
      <span className="flex min-w-0 flex-col">
        <span className="line-clamp-2 text-sm">
          {formatPostTitle(post.data, t)}
        </span>
        <span className="truncate text-muted-foreground text-xs">
          {inboxName}
        </span>
      </span>
    </span>
  )
}
