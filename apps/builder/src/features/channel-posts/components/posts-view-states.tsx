"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { NewspaperIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { connectTabPath } from "@/features/social-accounts/lib/connect-route"
import { CreatePostButton } from "./posts-header"

const EMPTY_COPY = {
  filtered: { hint: "posts.emptyHint", title: "posts.empty" },
  neverSynced: {
    hint: "posts.state.neverSyncedHint",
    title: "posts.state.neverSyncedTitle",
  },
  noChannel: {
    hint: "posts.state.noChannelHint",
    title: "posts.state.noChannelTitle",
  },
}

type EmptyKind = keyof typeof EMPTY_COPY

/** What an empty list says: connect a channel, load the first posts, or change a filter. */
export const PostsEmptyState = ({
  neverSynced,
  noChannel,
  onLoadPosts,
  readOnly,
  workspaceId,
}: {
  neverSynced: boolean
  noChannel: boolean
  onLoadPosts: () => void
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const kind: EmptyKind = emptyKind(noChannel, neverSynced)
  return (
    <div className="flex min-h-64 flex-col items-center justify-center gap-2 p-6 text-center">
      <NewspaperIcon className="size-8 text-muted-foreground" />
      <p className="font-medium">{t(EMPTY_COPY[kind].title)}</p>
      <p className="text-muted-foreground text-sm">
        {t(EMPTY_COPY[kind].hint)}
      </p>
      {kind === "noChannel" ? (
        <Link
          className={buttonVariants({ size: "sm", variant: "outline" })}
          href={`/space/${workspaceId}/dashboard`}
        >
          {t("posts.state.connectChannel")}
        </Link>
      ) : null}
      {kind === "neverSynced" ? (
        <Button disabled={readOnly} onClick={onLoadPosts} size="sm">
          {t("posts.state.loadPosts")}
        </Button>
      ) : null}
    </div>
  )
}

const emptyKind = (noChannel: boolean, neverSynced: boolean): EmptyKind => {
  if (noChannel) {
    return "noChannel"
  }
  return neverSynced ? "neverSynced" : "filtered"
}

export type StartState = "error" | "loading" | "noPage" | "noPosts" | null

/**
 * The empty-workspace states, only on the default landing (no tab chosen) and
 * only when nothing is composed and no search narrows the list: still loading,
 * no page to post to, or pages but no post anywhere (channel posts included).
 * A counts read that failed is an error, never "no posts".
 */
export const resolveStartState = ({
  channelPostsPending,
  countsReady,
  hasError,
  hasPage,
  pagesReady,
  probesChannels,
  rowsCount,
  showChosen,
}: {
  channelPostsPending: boolean
  countsReady: boolean
  hasError: boolean
  hasPage: boolean
  pagesReady: boolean
  probesChannels: boolean
  rowsCount: number
  showChosen: boolean
}): StartState => {
  if (showChosen) {
    return null
  }
  if (hasError) {
    return "error"
  }
  if (!countsReady) {
    return "loading"
  }
  if (!probesChannels) {
    return null
  }
  if (!pagesReady) {
    return "loading"
  }
  if (!hasPage) {
    return "noPage"
  }
  if (channelPostsPending) {
    return "loading"
  }
  return rowsCount === 0 ? "noPosts" : null
}

/** One card in place of the tabs and the list: connect a page, or write the first post. */
export const PostsStartCard = ({
  kind,
  readOnly,
  workspaceId,
}: {
  kind: "noPage" | "noPosts"
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const connecting = kind === "noPage"
  return (
    <section className="flex flex-col items-center gap-3 rounded-2xl border bg-card p-10 text-center">
      <NewspaperIcon className="size-8 text-muted-foreground" />
      <p className="font-medium">
        {t(connecting ? "posts.start.noPageTitle" : "posts.start.noPostsTitle")}
      </p>
      {connecting ? (
        <Link
          className={buttonVariants({ size: "sm" })}
          href={connectTabPath(workspaceId)}
        >
          {t("posts.start.noPageAction")}
        </Link>
      ) : (
        <CreatePostButton
          readOnly={readOnly}
          variant="outline"
          workspaceId={workspaceId}
        />
      )}
    </section>
  )
}

/** "n posts need attention", with a link to that tab; shown only when n is above zero. */
export const NeedsAttentionAlert = ({
  count,
  workspaceId,
}: {
  count: number
  workspaceId: string
}) => {
  const t = useTranslations()
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-destructive/10 px-3.5 py-2">
      <p className="font-semibold text-[13px] leading-snug">
        {t("posts.alerts.needsAttention", { count })}
      </p>
      <Link
        className={buttonVariants({ size: "sm", variant: "outline" })}
        href={`/space/${workspaceId}/posts?show=needsAttention`}
      >
        {t("posts.alerts.view")}
      </Link>
    </div>
  )
}
