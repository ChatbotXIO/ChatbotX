"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { useTranslations } from "next-intl"
import { RECOMMENDATION_ICONS } from "../lib/review-thread"
import { ROW_PILL_CLASS } from "../lib/tag-preview"
import type { ConversationReviewResource } from "../schema/resource"

type ReviewRowLabelProps = {
  review:
    | Pick<ConversationReviewResource, "recommendation" | "deletedAt">
    | null
    | undefined
}

/**
 * The review's verdict on a conversation row: a thumb and a text label (never
 * a colour or a glyph alone). A removed review says so; a review with no
 * recommendation, or a row without a review, shows nothing.
 */
export function ReviewRowLabel({ review }: ReviewRowLabelProps) {
  const t = useTranslations()
  if (!review) {
    return null
  }
  if (review.deletedAt !== null) {
    return (
      <Badge
        className={`${ROW_PILL_CLASS} shrink-0 text-muted-foreground`}
        variant="outline"
      >
        {t("reviews.rowDeleted")}
      </Badge>
    )
  }
  if (!review.recommendation) {
    return null
  }
  const isPositive = review.recommendation === "positive"
  const Icon = RECOMMENDATION_ICONS[review.recommendation]
  return (
    <Badge className={`${ROW_PILL_CLASS} shrink-0 gap-1`} variant="outline">
      <Icon aria-hidden className="size-3" />
      {isPositive
        ? t("reviews.rowRecommends")
        : t("reviews.rowDoesNotRecommend")}
    </Badge>
  )
}
