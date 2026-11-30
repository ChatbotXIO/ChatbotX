import type { useTranslations } from "next-intl"
import type { z } from "zod"
import { channelLabel } from "@/features/inboxes/lib/channel-label"
import { PROVIDER_LABELS } from "@/features/social-accounts/lib/connections"
import type { channelPostManagementItem } from "../schema/management"
import { providerOfPostChannel } from "./post-provider"
import { resolvePostTile } from "./post-type-style"

type TitledPost = Pick<
  z.infer<typeof channelPostManagementItem>,
  "caption" | "channel" | "contentType" | "externalPostId" | "liveStatus"
>

/**
 * What a post is called in a list: its caption, or, when it has none, its
 * network, type and platform id (for example "TikTok Video · 1234567890").
 */
export const formatPostTitle = (
  post: TitledPost,
  t: ReturnType<typeof useTranslations>,
): string => {
  if (post.caption?.trim()) {
    return post.caption
  }
  const provider = providerOfPostChannel(post.channel)
  const tile = post.contentType === "other" ? undefined : resolvePostTile(post)
  return t("posts.untitledPost", {
    id: post.externalPostId,
    network: provider ? PROVIDER_LABELS[provider] : channelLabel(post.channel),
    type: t(`posts.${tile?.labelKey ?? "postType.post"}`),
  })
}
