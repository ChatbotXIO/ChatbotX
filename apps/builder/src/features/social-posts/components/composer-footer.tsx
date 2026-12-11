"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { ReviewFooter } from "@/features/social-posts-ai/components/review-footer"
import { PublishNowButton } from "./publish-now-button"

/**
 * The composer's bottom bar: what is left before posting (the review count,
 * or the server's refusal, which wins), then Cancel, Save draft, Schedule and
 * Publish now. A post an AI series wrote, waiting for a person, has "Approve"
 * instead of Schedule and Publish now: those routes refuse it.
 */
export const ComposerFooter = ({
  approval,
  canSave,
  cancelHref,
  fillAction,
  footerNote,
  isPromptDraft,
  isSaving,
  mediaWaitKind,
  onPublish,
  onSaveDraft,
  onSchedule,
  publishDisabled,
  refusedCount,
  reviewCount,
  scheduleDisabled,
  scheduleLabel,
}: {
  approval: { disabled: boolean; label: string; onApprove: () => void } | null
  canSave: boolean
  cancelHref: string
  fillAction: { label: string; onClick: () => void } | null
  /** The missing-facts note, shown while the review has nothing to say. */
  footerNote: ReactNode
  isPromptDraft: boolean
  isSaving: boolean
  /** The kind of file still being optimized, or `null`. Publish now waits; scheduling does not. */
  mediaWaitKind: "image" | "video" | null
  onPublish: () => void
  onSaveDraft: () => void
  onSchedule: () => void
  publishDisabled: boolean
  /** Issues the server refused the last save with. */
  refusedCount: number
  reviewCount: number
  scheduleDisabled: boolean
  scheduleLabel: string | null
}) => {
  const t = useTranslations()
  return (
    <footer className="flex flex-wrap items-center justify-end gap-2 rounded-xl border bg-card p-3">
      {refusedCount === 0 && reviewCount > 0 ? (
        <ReviewFooter action={fillAction ?? undefined} count={reviewCount} />
      ) : null}
      {refusedCount === 0 && reviewCount === 0 ? footerNote : null}
      {mediaWaitKind ? (
        <p className="me-auto text-muted-foreground text-sm">
          {t("composer.mediaStatus.scheduleHint", { kind: mediaWaitKind })}
        </p>
      ) : null}
      {refusedCount > 0 ? (
        <p className="me-auto text-destructive text-sm">
          {t("composer.issueCount", { count: refusedCount })}
        </p>
      ) : null}
      <Link className={buttonVariants({ variant: "ghost" })} href={cancelHref}>
        {t("actions.cancel")}
      </Link>
      <Button
        disabled={!canSave}
        onClick={onSaveDraft}
        type="button"
        variant="outline"
      >
        {isSaving ? <Loader2Icon className="animate-spin" /> : null}
        {t("composer.saveDraft")}
      </Button>
      {approval ? (
        <Button
          disabled={approval.disabled}
          onClick={approval.onApprove}
          type="button"
        >
          {isSaving ? <Loader2Icon className="animate-spin" /> : null}
          {approval.label}
        </Button>
      ) : (
        <>
          <Button
            disabled={scheduleDisabled}
            onClick={onSchedule}
            type="button"
            variant={isPromptDraft ? "default" : "outline"}
          >
            {scheduleLabel ?? t("composer.schedule")}
          </Button>
          <PublishNowButton
            disabled={publishDisabled}
            isPending={isSaving}
            onPublish={onPublish}
            variant={isPromptDraft ? "outline" : "default"}
            waitingFor={mediaWaitKind}
          />
        </>
      )}
    </footer>
  )
}
