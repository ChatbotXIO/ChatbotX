"use client"

import { useTranslations } from "next-intl"
import { SocialPostPerformance } from "@/features/post-analytics/components/social-post-performance"
import type { ComposerPost } from "../lib/composer-state"

/** How a post does on the pages it is out on; nothing while it is on none. */
export const PostPerformanceSection = ({
  post,
  workspaceId,
}: {
  post: ComposerPost
  workspaceId: string
}) => {
  const t = useTranslations()
  if (!post.targets.some((target) => target.status === "published")) {
    return null
  }
  return (
    <section
      aria-labelledby="composer-performance"
      className="space-y-2 rounded-xl border p-3"
    >
      <h2 className="font-semibold text-sm" id="composer-performance">
        {t("posts.analytics.perPost.title")}
      </h2>
      <p className="text-muted-foreground text-xs">
        {t("posts.analytics.perPost.description")}
      </p>
      <SocialPostPerformance socialPostId={post.id} workspaceId={workspaceId} />
    </section>
  )
}
