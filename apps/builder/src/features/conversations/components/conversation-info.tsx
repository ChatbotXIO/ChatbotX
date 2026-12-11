"use client"

import { buildPostLink } from "@chatbotx.io/business/utils"
import type { ChannelType } from "@chatbotx.io/database/partials"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import { isValid } from "date-fns"
import { ShoppingBagIcon } from "lucide-react"
import Image from "next/image"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useEffect } from "react"
import { useChatStore } from "@/features/chat/store/chat-store-provider"
import { getBrowserTimezone } from "@/features/contact-filter/lib/timezone"
import { useTimeDisplayFormat } from "@/features/workspaces/provider/workspace-display-settings-provider"
import { useWorkspaceId } from "@/hooks/routing"
import { PostFilterShortcut } from "./post-filter-shortcut"
import { ReviewHeader } from "./review-header"

const POST_CREATED_AT_FORMAT = {
  hour: "2-digit",
  minute: "2-digit",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
} as const

export function ConversationInfo() {
  const t = useTranslations()
  const { formatDateTime } = useTimeDisplayFormat()
  const workspaceId = useWorkspaceId()
  const { activePost, loadActivePost, activeConversationId, conversations } =
    useChatStore((state) => state)

  const activeConversation = conversations.find(
    (c) => c.id === activeConversationId,
  )
  const channel = activeConversation?.contactInboxes?.[0]?.channel as
    | ChannelType
    | undefined
  const postLink =
    activePost?.link ??
    (channel &&
    activeConversation?.sourceId &&
    conversationKindOfSource(activeConversation.sourceId) === "comment"
      ? buildPostLink(channel, activeConversation.sourceId)
      : null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on conversation change only
  useEffect(() => {
    loadActivePost(workspaceId)
  }, [activeConversationId])

  const isCommentThread =
    activeConversation !== undefined &&
    conversationKindOfSource(activeConversation.sourceId) === "comment"

  // The meta row (post link, filter icon, mark) belongs to every comment
  // thread, whether or not the provider returned the post's details.
  const isOrderMarked =
    isCommentThread && Boolean(activeConversation.orderMarkedAt)

  // A review thread has no post: its header is the review itself.
  if (
    activeConversation &&
    conversationKindOfSource(activeConversation.sourceId) === "review"
  ) {
    return <ReviewHeader conversation={activeConversation} />
  }

  if (!(activePost || isCommentThread)) {
    return null
  }

  const createdAt = activePost?.createdAt
    ? new Date(activePost.createdAt)
    : null

  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-b py-3">
      {activePost?.from?.name && (
        <span className="font-semibold text-foreground text-sm">
          {activePost.from.name}
        </span>
      )}
      {activePost?.text && (
        <p className="whitespace-pre-line text-muted-foreground text-xs">
          {activePost.text}
        </p>
      )}
      {activePost?.picture && (
        <Image
          alt=""
          className="shrink-0 rounded object-cover"
          height={100}
          src={activePost.picture}
          unoptimized
          width={100}
        />
      )}
      {createdAt && isValid(createdAt) && (
        <span className="text-[11px] text-muted-foreground">
          {formatDateTime(createdAt, {
            ...POST_CREATED_AT_FORMAT,
            // Browser zone, not next-intl's (cookie/UTC): this has always been local time.
            timeZone: getBrowserTimezone(),
          })}
        </span>
      )}
      {(postLink || isCommentThread) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {postLink && (
            <Link
              className="text-[11px] text-primary hover:underline"
              href={postLink}
              rel="noopener noreferrer"
              target="_blank"
            >
              {t("messages.viewPost")}
            </Link>
          )}
          {activeConversation && isCommentThread && (
            <PostFilterShortcut
              conversation={activeConversation}
              workspaceId={workspaceId}
            />
          )}
          {isOrderMarked && (
            <OrderMarkedBadge label={t("inboxFilters.orderMark.label")} />
          )}
        </div>
      )}
    </div>
  )
}

/** Non-interactive: marking and unmarking live in the conversation's action menu. */
function OrderMarkedBadge({ label }: { label: string }) {
  return (
    <span className="inline-flex w-fit items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[11px] text-primary">
      <ShoppingBagIcon aria-hidden className="size-3" />
      {label}
    </span>
  )
}
