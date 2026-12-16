"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { hoursLeft, postNeedsMedia } from "@/features/social-posts/lib/approval"
import { useAwaitingApproval } from "../hooks/use-approval"
import { ApproveAllDialog } from "./approve-all-dialog"
import { LoadError } from "./load-error"
import { PendingApprovalCard } from "./pending-approval-card"

const SKELETON_CARDS = ["first", "second", "third"] as const

/**
 * "Waiting for your approval" (screen 22): the posts AI wrote, soonest first,
 * a page at a time, each with Approve, View and edit and Discard; the posts
 * whose time passed apart below; and, when several are still in time, one
 * button that approves them all after listing them. Only a skeleton shows while loading, and
 * nothing when no post waits.
 */
export const PendingApprovalList = ({
  readOnly,
  workspaceId,
}: {
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const pending = useAwaitingApproval(workspaceId, "pending")
  const expired = useAwaitingApproval(workspaceId, "expired")
  const [approvingAll, setApprovingAll] = useState(false)

  const header = (
    // The open tab already names the list on screen.
    <h2 className="sr-only">{t("socialPostsAi.approval.title")}</h2>
  )
  const frame = (body: React.ReactNode) => (
    <div className="w-full space-y-3 pb-8">
      {header}
      {body}
    </div>
  )

  if (pending.isError || expired.isError) {
    return frame(
      <LoadError
        onRetry={() => {
          pending.refetch()
          expired.refetch()
        }}
      />,
    )
  }
  if (!(pending.data && expired.data)) {
    return frame(
      <div aria-busy className="space-y-2.5">
        {SKELETON_CARDS.map((card) => (
          <Skeleton className="h-32 w-full rounded-xl" key={card} />
        ))}
      </div>,
    )
  }

  const inTime = pending.data.pages.flatMap((page) => page.items)
  const late = expired.data.pages.flatMap((page) => page.items)
  // Only what the server would approve as planned: still ahead and with its picture.
  const now = new Date()
  const ahead = inTime.filter(
    (post) =>
      post.approvalSlotAt && hoursLeft(post.approvalSlotAt, now) !== null,
  )
  const approvable = ahead.filter((post) => !postNeedsMedia(post))
  const noPicture = ahead.length - approvable.length
  // The intro speaks of the posts still in time; the ones past their time are a section of their own.
  const total = inTime.length
  const more = pending.hasNextPage
  /** One post is approved on its own card: a second button for it would only repeat that one. */
  const approvesSeveral = approvable.length > 1

  return (
    <div className="flex min-h-full w-full flex-col">
      {header}
      <div className="flex-1 space-y-3 pt-2 pb-6">
        {total === 0 && late.length === 0 ? (
          <div className="space-y-2">
            <p className="text-muted-foreground text-sm">
              {t("socialPostsAi.approval.emptyHint")}
            </p>
            <Link
              className={buttonVariants({ size: "sm", variant: "outline" })}
              href={`/space/${workspaceId}/posts/ai-series`}
            >
              {t("socialPostsAi.series.entry")}
            </Link>
          </div>
        ) : null}
        {total > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] text-muted-foreground">
              {t("socialPostsAi.approval.intro", {
                count: total,
                more: more ? "yes" : "no",
              })}
            </p>
            {approvesSeveral ? (
              <Button
                disabled={readOnly}
                onClick={() => setApprovingAll(true)}
                size="sm"
                type="button"
                variant="outline"
              >
                {t(
                  more
                    ? "socialPostsAi.approval.approveAllShown"
                    : "socialPostsAi.approval.approveAll",
                  { count: approvable.length },
                )}
              </Button>
            ) : null}
          </div>
        ) : null}
        {approvesSeveral && noPicture > 0 ? (
          <p className="text-muted-foreground text-xs">
            {t("socialPostsAi.approval.leftOutNoPicture", { count: noPicture })}
          </p>
        ) : null}
        {approvesSeveral && more ? (
          <p className="text-muted-foreground text-xs">
            {t("socialPostsAi.approval.leftOutNotLoaded")}
          </p>
        ) : null}
        <ul className="space-y-2.5">
          {inTime.map((post) => (
            <PendingApprovalCard
              key={post.id}
              post={post}
              readOnly={readOnly}
              workspaceId={workspaceId}
            />
          ))}
        </ul>
        {pending.hasNextPage ? (
          <Button
            disabled={pending.isFetchingNextPage}
            onClick={() => pending.fetchNextPage()}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("socialPostsAi.approval.loadMore")}
          </Button>
        ) : null}
        <ul className="space-y-2.5">
          {late.map((post) => (
            <PendingApprovalCard
              key={post.id}
              post={post}
              readOnly={readOnly}
              workspaceId={workspaceId}
            />
          ))}
        </ul>
        {expired.hasNextPage ? (
          <Button
            disabled={expired.isFetchingNextPage}
            onClick={() => expired.fetchNextPage()}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("socialPostsAi.approval.loadMore")}
          </Button>
        ) : null}
      </div>

      <ApproveAllDialog
        onOpenChange={setApprovingAll}
        open={approvingAll}
        posts={approvable}
        workspaceId={workspaceId}
      />
    </div>
  )
}
