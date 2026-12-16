"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { APPROVE_MANY_MAX } from "@chatbotx.io/utils/social-post"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTimeZone, useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import type { z } from "zod"
import type { ComposerPost } from "@/features/social-posts/lib/composer-state"
import { postActionErrorMessage } from "@/features/social-posts/lib/quota-message"
import type { approveManySocialPostsResponse } from "@/features/social-posts/schema"
import { useApproveManyPosts } from "../hooks/use-approval"

type Result = z.infer<typeof approveManySocialPostsResponse>["results"][number]

/** A post whose chunk never reached the server: nothing was decided for it. */
const NOT_SENT = "notSent"

const REASON_KEYS = {
  [NOT_SENT]: "socialPostsAi.approval.result.notSent",
  alreadyDecided: "socialPostsAi.approval.result.alreadyDecided",
  approvalSlotPassed: "socialPostsAi.approval.result.approvalSlotPassed",
  factsChanged: "socialPostsAi.approval.result.factsChanged",
  socialPostChangedMeanwhile:
    "socialPostsAi.approval.result.socialPostChangedMeanwhile",
} as const

const reasonKey = (reason: string | undefined) =>
  reason && Object.hasOwn(REASON_KEYS, reason)
    ? REASON_KEYS[reason as keyof typeof REASON_KEYS]
    : "socialPostsAi.approval.result.other"

const chunksOf = <Item,>(items: readonly Item[], size: number): Item[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

/**
 * "Approve n posts still in time": lists each post with its time, confirms
 * once, then shows what happened to each. At most `APPROVE_MANY_MAX` posts go
 * in one call, so a longer list is sent in turns; a post that cannot be
 * approved (its time passed, the product changed, someone edited it) is told
 * apart and never blocks the others.
 */
export const ApproveAllDialog = ({
  onOpenChange,
  open,
  posts,
  workspaceId,
}: {
  onOpenChange: (open: boolean) => void
  open: boolean
  posts: ComposerPost[]
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const timezone = useTimeZone() ?? "UTC"
  const approveMany = useApproveManyPosts(workspaceId)
  const [results, setResults] = useState<Result[] | null>(null)
  // What was sent: the lists reload as posts are approved, so the dialog keeps
  // the posts it asked about instead of following the list it was opened from.
  const [sent, setSent] = useState<ComposerPost[] | null>(null)
  const shown = sent ?? posts

  const whenOf = (post: ComposerPost) =>
    post.approvalSlotAt
      ? format.dateTime(post.approvalSlotAt, {
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          month: "2-digit",
          timeZone: timezone,
          weekday: "short",
        })
      : ""
  const titleOf = (post: ComposerPost) =>
    post.text?.trim().split("\n")[0] || t("posts.calendar.noText")

  const confirm = async () => {
    setSent(posts)
    const collected: Result[] = []
    const chunks = chunksOf(posts, APPROVE_MANY_MAX)
    for (const [index, chunk] of chunks.entries()) {
      try {
        const answer = await approveMany.mutateAsync({
          posts: chunk.map((post) => ({
            id: post.id,
            updatedAt: post.updatedAt.toISOString(),
          })),
          workspaceId,
        })
        collected.push(...answer.results)
      } catch (error) {
        toast.error(postActionErrorMessage(error as Error, t))
        // This chunk and every later one was not decided: say so, never "could not approve".
        for (const later of chunks.slice(index)) {
          collected.push(
            ...later.map((post) => ({
              id: post.id,
              ok: false,
              reason: NOT_SENT,
            })),
          )
        }
        break
      }
    }
    setResults(collected)
  }

  const close = (next: boolean) => {
    if (!next) {
      setResults(null)
      setSent(null)
      approveMany.reset()
    }
    onOpenChange(next)
  }
  const resultOf = (post: ComposerPost) =>
    results?.find((result) => result.id === post.id)
  const approvedCount = results?.filter((result) => result.ok).length ?? 0

  return (
    <Dialog onOpenChange={close} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {results
              ? t("socialPostsAi.approval.allResultTitle", {
                  ok: approvedCount,
                  total: shown.length,
                })
              : t("socialPostsAi.approval.allTitle", { count: shown.length })}
          </DialogTitle>
          {results ? null : (
            <DialogDescription>
              {t("socialPostsAi.approval.allDescription")}
            </DialogDescription>
          )}
        </DialogHeader>
        <ul className="space-y-2">
          {shown.map((post) => {
            const result = resultOf(post)
            return (
              <li
                className="rounded-lg border bg-card px-3 py-2 text-sm"
                key={post.id}
              >
                <p className="font-semibold text-primary text-xs">
                  {whenOf(post)}
                </p>
                <p className="line-clamp-2 leading-snug">{titleOf(post)}</p>
                {results ? (
                  <p
                    className={
                      result?.ok
                        ? "text-green-700 text-xs dark:text-green-400"
                        : "text-amber-700 text-xs dark:text-amber-400"
                    }
                  >
                    {result?.ok
                      ? t("socialPostsAi.approval.result.approved")
                      : t(reasonKey(result?.reason))}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ul>
        <DialogFooter className="sticky -bottom-4 z-10 bg-popover">
          {results ? (
            <Button onClick={() => close(false)} type="button">
              {t("socialPostsAi.approval.allDone")}
            </Button>
          ) : (
            <Button
              disabled={approveMany.isPending || posts.length === 0}
              onClick={confirm}
              type="button"
            >
              {approveMany.isPending ? (
                <Loader2Icon aria-hidden className="animate-spin" />
              ) : null}
              {t("socialPostsAi.approval.allConfirm")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
