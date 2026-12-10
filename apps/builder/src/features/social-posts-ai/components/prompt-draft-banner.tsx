"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"

/**
 * "AI wrote this from your sentence" at the top of the composer opened from
 * the Posts page box, with the sentence and "Rewrite". Asking before it
 * replaces the seller's own edits is the caller's job.
 */
export const PromptDraftBanner = ({
  disabled = false,
  isRewriting = false,
  onRewrite,
  prompt,
}: {
  disabled?: boolean
  isRewriting?: boolean
  onRewrite: () => void
  /** The seller's sentence; empty when the box was left empty and the AI picked the idea. */
  prompt: string
}) => {
  const t = useTranslations()
  return (
    <section
      aria-label={t("socialPostsAi.draft.bannerTitle")}
      className="flex items-start justify-between gap-3 rounded-xl bg-primary/10 px-3.5 py-2"
    >
      <div className="min-w-0">
        <p className="font-semibold text-[11px] text-primary">
          {t("socialPostsAi.draft.bannerTitle")}
        </p>
        <p className="wrap-break-word text-[13px] text-foreground leading-snug">
          {prompt ? `“${prompt}”` : t("socialPostsAi.draft.bannerNoSentence")}
        </p>
      </div>
      <Button
        className="h-auto min-h-11 shrink-0 p-0 font-semibold text-[13px]"
        disabled={disabled || isRewriting}
        onClick={onRewrite}
        type="button"
        variant="link"
      >
        {isRewriting ? (
          <Loader2Icon aria-hidden className="animate-spin" />
        ) : null}
        {isRewriting
          ? t("socialPostsAi.draft.rewriting")
          : t("socialPostsAi.draft.rewrite")}
      </Button>
    </section>
  )
}
