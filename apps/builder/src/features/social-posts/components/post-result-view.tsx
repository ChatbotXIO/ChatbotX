"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useQuery } from "@tanstack/react-query"
import { CopyIcon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import { useDuplicatePost } from "../hooks/use-duplicate-post"
import {
  buildContent,
  type ComposerPost,
  stateFromPost,
} from "../lib/composer-state"
import { ComposerPreviewAside } from "./composer-preview-aside"
import { PostPerformanceSection } from "./post-performance-section"
import { PostSettingsSummary } from "./post-settings-summary"
import type { TargetDestination } from "./target-card"
import { TargetStatusList } from "./target-status"

/**
 * A post whose publishing started: how it went on each page, what can still be
 * done there, and how it looks. Nothing in it can be edited, so there is no
 * editor: a copy is what a seller changes and publishes again.
 */
export const PostResultView = ({
  destinations,
  post,
  readOnly,
  workspaceId,
}: {
  destinations: Map<string, TargetDestination>
  post: ComposerPost
  /** The workspace is blocked: the actions are refused by the server. */
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const duplicate = useDuplicatePost(workspaceId)
  const state = stateFromPost(post)
  const preview = useQuery(
    orpc.socialPostsAPIs.privatePreviewSocialPostAPI.queryOptions({
      input: { ...buildContent(state), workspaceId },
    }),
  )
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-semibold text-lg">{t("composer.resultTitle")}</h1>
        <Button
          disabled={readOnly || duplicate.isPending}
          onClick={() => duplicate.mutate({ id: post.id, workspaceId })}
          size="sm"
          type="button"
          variant="outline"
        >
          {duplicate.isPending ? (
            <Loader2Icon aria-hidden className="animate-spin" />
          ) : (
            <CopyIcon aria-hidden />
          )}
          {t("actions.duplicate")}
        </Button>
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6">
          <TargetStatusList
            disabled={readOnly}
            post={post}
            workspaceId={workspaceId}
          />
          <PostSettingsSummary post={post} workspaceId={workspaceId} />
          <PostPerformanceSection post={post} workspaceId={workspaceId} />
        </div>
        <ComposerPreviewAside
          destinations={destinations}
          hasError={preview.isError}
          isLoading={preview.isFetching}
          items={preview.data?.items ?? []}
          media={state.media}
          targets={state.targets}
        />
      </div>
    </div>
  )
}
