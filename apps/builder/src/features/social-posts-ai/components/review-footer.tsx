"use client"

import { useTranslations } from "next-intl"
import { NeedsInputNote } from "./needs-input-note"

/** "n things left before posting"; nothing when the post is ready. */
export const ReviewFooter = ({
  action,
  count,
}: {
  action?: { label: string; onClick: () => void }
  count: number
}) => {
  const t = useTranslations()
  if (count === 0) {
    return null
  }
  return (
    <div className="w-full">
      <NeedsInputNote action={action}>
        {t("socialPostsAi.review.remaining", { count })}
      </NeedsInputNote>
    </div>
  )
}
