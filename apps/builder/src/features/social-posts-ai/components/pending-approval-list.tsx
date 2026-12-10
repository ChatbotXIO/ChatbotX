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
 * a page at a time, each with View and edit, Discard and Approve; the posts
 * whose time passed apart below; and one button that approves every post still
 * in time after listing them. Only a skeleton shows while loading, and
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
    <header>
      <h2 className="font-semibold text-lg">
        {t("socialPostsAi.approval.title")}
      </h2>
    </header>
  )
  const frame = (body: React.ReactNode) => (
    <div className="w-full max-w-2xl space-y-3 pb-8">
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

  return (
    <div className="flex min-h-full w-full max-w-2xl flex-col">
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
          <p className="text-[13px] text-muted-foreground">
            {t("socialPostsAi.approval.intro", {
              count: total,
              more: more ? "yes" : "no",
            })}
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

      {approvable.length > 0 ? (
        <footer className="space-y-2 border-t pt-3">
          <Button
            disabled={readOnly}
            onClick={() => setApprovingAll(true)}
            type="button"
          >
            {t(
              pending.hasNextPage
                ? "socialPostsAi.approval.approveAllShown"
                : "socialPostsAi.approval.approveAll",
              { count: approvable.length },
            )}
          </Button>
          <p className="text-muted-foreground text-xs">
            {t("socialPostsAi.approval.approveAllNote")}
          </p>
          {noPicture > 0 ? (
            <p className="text-center text-muted-foreground text-xs">
              {t("socialPostsAi.approval.leftOutNoPicture", {
                count: noPicture,
              })}
            </p>
          ) : null}
          {pending.hasNextPage ? (
            <p className="text-center text-muted-foreground text-xs">
              {t("socialPostsAi.approval.leftOutNotLoaded")}
            </p>
          ) : null}
        </footer>
      ) : null}
      <ApproveAllDialog
        onOpenChange={setApprovingAll}
        open={approvingAll}
        posts={approvable}
        workspaceId={workspaceId}
      />
    </div>
  )
}
