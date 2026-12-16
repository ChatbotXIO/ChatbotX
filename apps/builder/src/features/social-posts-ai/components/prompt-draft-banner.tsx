"use client"

import { useTranslations } from "next-intl"

/**
 * "AI wrote this from your sentence" at the top of the composer opened from
 * the Posts page box, with the sentence. With no sentence the box was left
 * empty and the AI picked the idea, which is all the banner says then. A new
 * version is asked for with "Write it better" under the text.
 */
export const PromptDraftBanner = ({
  prompt,
}: {
  /** The seller's sentence; empty when the box was left empty and the AI picked the idea. */
  prompt: string
}) => {
  const t = useTranslations()
  const title = prompt
    ? t("socialPostsAi.draft.bannerTitle")
    : t("socialPostsAi.draft.bannerNoSentence")
  return (
    <section
      aria-label={title}
      className="rounded-xl bg-primary/10 px-3.5 py-2"
    >
      <p className="font-semibold text-[11px] text-primary">{title}</p>
      {prompt ? (
        <p className="wrap-break-word text-[13px] text-foreground leading-snug">
          {`“${prompt}”`}
        </p>
      ) : null}
    </section>
  )
}
