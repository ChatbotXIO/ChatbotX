"use client"

import { buildPostLink } from "@chatbotx.io/business/utils"
import type { ChannelType } from "@chatbotx.io/database/partials"
import { isValid } from "date-fns"
import Image from "next/image"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useEffect } from "react"
import { useChatStore } from "@/features/chat/store/chat-store-provider"
import { getBrowserTimezone } from "@/features/contact-filter/lib/timezone"
import { useTimeDisplayFormat } from "@/features/workspaces/provider/workspace-display-settings-provider"
import { useWorkspaceId } from "@/hooks/routing"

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
    (channel && activeConversation?.sourceId
      ? buildPostLink(channel, activeConversation.sourceId)
      : null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on conversation change only
  useEffect(() => {
    loadActivePost(workspaceId)
  }, [activeConversationId])

  if (!activePost) {
    return null
  }

  const createdAt = activePost.createdAt ? new Date(activePost.createdAt) : null

  return (
    <div className="border-b py-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        {activePost.from?.name && (
          <span className="font-semibold text-foreground text-sm">
            {activePost.from.name}
          </span>
        )}
        {activePost.text && (
          <p className="whitespace-pre-line text-muted-foreground text-xs">
            {activePost.text}
          </p>
        )}
        {activePost.picture && (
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
      </div>
    </div>
  )
}
