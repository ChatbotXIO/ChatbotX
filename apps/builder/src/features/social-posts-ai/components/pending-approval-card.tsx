"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTimeZone, useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { Thumbnail } from "@/features/social-posts/components/composed-posts-table"
import { RemoveDialog } from "@/features/social-posts/components/remove-dialog"
import { hoursLeft, postNeedsMedia } from "@/features/social-posts/lib/approval"
import type { ComposerPost } from "@/features/social-posts/lib/composer-state"
import {
  useApprovePost,
  useRejectPost,
  useReportApprovalFailure,
} from "../hooks/use-approval"
import type { FactsChange } from "../lib/approve-failure"
import { FactsNote } from "./facts-note"
import { PickTimeDialog } from "./pick-time-dialog"

const tag =
  "rounded-lg bg-amber-500/10 px-3 py-2 font-semibold text-[13px] text-amber-700 leading-snug dark:text-amber-400"

/**
 * One post an AI series wrote, waiting for a person: its time, text and where
 * it goes, with View and edit, Discard and Approve. A post past its time is
 * not approved as planned: "Pick another time" approves it at a new one. The
 * approval carries the `updatedAt` the person saw (a changed post answers 409
 * and the list reloads); a changed product shows what changed and asks again
 * with `acknowledgeChanges`.
 */
export const PendingApprovalCard = ({
  post,
  readOnly,
  workspaceId,
}: {
  /** A post of the waiting list: `factsChanged` says the product it names changed since it was written. */
  post: ComposerPost & { factsChanged?: FactsChange | null }
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const timezone = useTimeZone() ?? "UTC"
  const approve = useApprovePost(workspaceId)
  const reject = useRejectPost(workspaceId)
  const report = useReportApprovalFailure()
  // What the server answered to a press (409 `factsChanged`): the values the
  // person is shown and may acknowledge. The list's own `factsChanged` is a
  // display-only hint and is never acknowledged: it may be stale by the press.
  const [pressedFacts, setFacts] = useState<FactsChange | null>(null)
  const facts = pressedFacts ?? post.factsChanged ?? null
  const [picking, setPicking] = useState(false)

  const { approvalSlotAt: slot } = post
  const left = slot ? hoursLeft(slot, new Date()) : null
  // Expiry runs a little after the slot: until then a post whose time passed is still `pending`.
  const expired = post.approvalState === "expired" || left === null
  const needsMedia = postNeedsMedia(post)
  const busy = readOnly || approve.isPending || reject.isPending
  const day = slot
    ? format.dateTime(slot, {
        day: "2-digit",
        month: "2-digit",
        timeZone: timezone,
        weekday: "short",
      })
    : ""
  const time = slot
    ? format.dateTime(slot, {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: timezone,
      })
    : ""
  const title = post.text?.trim().split("\n")[0] || t("posts.calendar.noText")
  const destinations = [
    ...new Set(post.targets.map((target) => target.destination.name)),
  ].join(", ")
  const drawnByAi = post.media.some((file) => file.aiGenerated)

  const decide = (scheduledAt?: Date) =>
    approve.mutate(
      {
        acknowledgeChanges: pressedFacts ? true : undefined,
        expectedUpdatedAt: post.updatedAt.toISOString(),
        id: post.id,
        scheduledAt: scheduledAt?.toISOString(),
        workspaceId,
      },
      {
        onError: (error) => {
          const failure = report(error)
          if (failure.kind === "factsChanged") {
            setFacts(failure.facts)
          }
          // The slot passed under the person's hand: the way forward is a new time.
          setPicking(failure.kind === "slotPassed")
        },
        onSuccess: () => {
          setFacts(null)
          setPicking(false)
          toast.success(t("socialPostsAi.approval.result.approved"))
        },
      },
    )

  return (
    <li
      className={cn(
        "space-y-2 rounded-xl border bg-card p-3.5",
        expired && "opacity-85",
      )}
    >
      <div className="flex items-start gap-3">
        {expired ? null : <Thumbnail className="size-13" post={post} />}
        <div className="min-w-0 flex-1 space-y-0.5">
          <p
            className={cn(
              "font-semibold text-xs",
              expired ? "text-muted-foreground" : "text-primary",
            )}
          >
            {expired
              ? t("socialPostsAi.approval.pastTime", { date: day, time })
              : [
                  t("socialPostsAi.approval.publishAt", { date: day, time }),
                  left === null
                    ? null
                    : t("socialPostsAi.approval.hoursLeft", { count: left }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
          </p>
          <p className="line-clamp-2 font-semibold text-sm leading-snug">
            {title}
          </p>
          <p className="text-muted-foreground text-xs">
            {expired
              ? t("socialPostsAi.approval.notApproved")
              : [
                  destinations,
                  drawnByAi ? t("socialPostsAi.approval.aiPicture") : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
          </p>
        </div>
      </div>

      {needsMedia ? (
        <p className={tag} id={`needs-media-${post.id}`}>
          {t("socialPostsAi.approval.needsMedia")}
        </p>
      ) : null}
      {facts ? <FactsNote facts={facts} /> : null}

      <div className="flex flex-wrap gap-2">
        {expired ? (
          <Button
            aria-describedby={needsMedia ? `needs-media-${post.id}` : undefined}
            disabled={busy || needsMedia}
            onClick={() => setPicking(true)}
            type="button"
            variant="outline"
          >
            {t("socialPostsAi.approval.pickTime")}
          </Button>
        ) : (
          <Link
            className={buttonVariants({ variant: "outline" })}
            href={`/space/${workspaceId}/posts/${post.id}/edit`}
          >
            {t("socialPostsAi.approval.viewEdit")}
          </Link>
        )}
        <RemoveDialog
          busy={busy}
          confirmLabel={t("socialPostsAi.approval.discard")}
          description={t("socialPostsAi.approval.discardDescription", {
            time: `${day} ${time}`,
          })}
          onConfirm={() =>
            reject.mutate({ id: post.id, workspaceId }, { onError: report })
          }
          title={t("socialPostsAi.approval.discardTitle")}
          triggerLabel={t(
            expired
              ? "socialPostsAi.approval.discardShort"
              : "socialPostsAi.approval.discard",
          )}
        />
        {expired ? null : (
          <Button
            aria-describedby={needsMedia ? `needs-media-${post.id}` : undefined}
            disabled={busy || needsMedia}
            onClick={() => decide()}
            type="button"
          >
            {approve.isPending ? (
              <Loader2Icon aria-hidden className="animate-spin" />
            ) : null}
            {t(
              pressedFacts
                ? "socialPostsAi.approval.approveAnyway"
                : "socialPostsAi.approval.approve",
            )}
          </Button>
        )}
      </div>

      <PickTimeDialog
        onConfirm={(at) => decide(at)}
        onOpenChange={setPicking}
        open={picking}
        pending={approve.isPending}
      />
    </li>
  )
}
