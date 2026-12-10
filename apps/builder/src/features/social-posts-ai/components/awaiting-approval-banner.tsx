"use client"

import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { useTranslations } from "next-intl"
import type { useAwaitingTotal } from "../hooks/use-approval"

/**
 * "n AI-written posts are waiting for your approval", on the Posts page, with
 * a link to the list. It counts only the posts still in time; the ones whose
 * time passed unapproved are a smaller link of their own, so they never keep
 * the banner loud for good. Nothing while loading or when no post waits. The
 * counts come from the page's own `useAwaitingTotal`, which reads the same
 * pages the list does, so the list opens from the cache.
 */
export const AwaitingApprovalBanner = ({
  awaiting,
  workspaceId,
}: {
  awaiting: ReturnType<typeof useAwaitingTotal>
  workspaceId: string
}) => {
  const t = useTranslations()
  if (awaiting.isPending || awaiting.isError || awaiting.count === 0) {
    return null
  }
  const { inTime, late } = awaiting
  const href = `/space/${workspaceId}/posts?show=awaiting`

  return (
    <div className="space-y-1">
      {inTime.count > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-primary/10 px-3.5 py-2">
          <p className="font-semibold text-[13px] leading-snug">
            {t("socialPostsAi.approval.banner", {
              count: inTime.count,
              more: inTime.hasMore ? "yes" : "no",
            })}
          </p>
          <Link
            className={cn(
              buttonVariants({ variant: "link" }),
              "min-h-11 px-0 font-semibold text-[13px]",
            )}
            href={href}
          >
            {t("socialPostsAi.approval.bannerAction")}
          </Link>
        </div>
      ) : null}
      {late.count > 0 ? (
        <Link
          className="flex min-h-11 items-center text-muted-foreground text-xs underline"
          href={href}
        >
          {t("socialPostsAi.approval.bannerExpired", {
            count: late.count,
            more: late.hasMore ? "yes" : "no",
          })}
        </Link>
      ) : null}
    </div>
  )
}
