"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { FilterIcon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { logger } from "@/lib/log"
import { client } from "@/lib/orpc/orpc"
import {
  useCanFilterByContactInfo,
  useConversationFilterUrl,
  useHasStore,
} from "../hooks/use-conversation-filter-url"
import { applyPostsDraft, draftOf } from "../lib/source-filters"
import type { ConversationResource } from "../schema/resource"

type PostFilterShortcutProps = {
  workspaceId: string
  conversation: Pick<ConversationResource, "sourceId"> & {
    contactInboxes: readonly { inboxId: string }[]
  }
}

/**
 * "Filter conversations from this post", an icon button next to the post's
 * link in the post block of a comment thread: looks the thread's post up by its platform id and inbox (the list filters by
 * the post's own id) and applies it as the Source filter.
 */
export function PostFilterShortcut({
  conversation,
  workspaceId,
}: PostFilterShortcutProps) {
  const t = useTranslations()
  const [, setUrlFilters] = useConversationFilterUrl({
    canFilterByContactInfo: useCanFilterByContactInfo(),
    hasStore: useHasStore(),
  })
  const [isLooking, setIsLooking] = useState(false)
  const inboxId = conversation.contactInboxes[0]?.inboxId
  const externalPostId = conversation.sourceId
  if (!(inboxId && externalPostId)) {
    return null
  }

  const filterByPost = async () => {
    setIsLooking(true)
    try {
      const { items } =
        await client.channelPostManagementAPIs.privateListManagedChannelPostsAPI(
          {
            workspaceId,
            inboxIds: [inboxId],
            search: externalPostId,
            // Every post, not only the ones that already have comments counted.
            hasComments: "false",
            limit: 10,
          },
        )
      const post = items.find(
        (item) =>
          item.externalPostId === externalPostId && item.inboxId === inboxId,
      )
      if (!post) {
        toast.error(t("inboxFilters.postShortcut.notFound"))
        return
      }
      setUrlFilters((current) =>
        applyPostsDraft(
          current,
          {
            ...draftOf(current),
            postMode: "commentThread",
            postIds: [post.id],
          },
          "include",
        ),
      )
    } catch (err) {
      logger.warn({ err, workspaceId }, "post filter shortcut: lookup failed")
      toast.error(t("inboxFilters.postShortcut.error"))
    } finally {
      setIsLooking(false)
    }
  }

  const label = t("inboxFilters.postShortcut.label")
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            className="size-7"
            disabled={isLooking}
            onClick={filterByPost}
            size="icon"
            type="button"
            variant="outline"
          />
        }
      >
        {isLooking ? (
          <Loader2Icon aria-hidden className="size-3.5 animate-spin" />
        ) : (
          <FilterIcon aria-hidden className="size-3.5" />
        )}
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}
