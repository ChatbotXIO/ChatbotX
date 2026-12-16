import type { ReactNode } from "react"
import { PostsSectionShell } from "@/features/channel-posts/components/posts-section-shell"
import { PostsTabs } from "@/features/channel-posts/components/posts-tabs"
import { SocialPostsRealtimeSync } from "@/features/social-posts/components/social-posts-realtime-sync"
import { AssistantLauncher } from "@/features/social-posts-ai/components/assistant-launcher"
import { resolveGuardedWorkspaceId } from "@/lib/auth/require-workspace-permission"

export default async function PostsLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = await resolveGuardedWorkspaceId(params, "broadcast")

  return (
    <div className="pb-36">
      <SocialPostsRealtimeSync />
      <PostsTabs workspaceId={workspaceId} />
      <PostsSectionShell workspaceId={workspaceId}>
        {children}
      </PostsSectionShell>
      <AssistantLauncher workspaceId={workspaceId} />
    </div>
  )
}
