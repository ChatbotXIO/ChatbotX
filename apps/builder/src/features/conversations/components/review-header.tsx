"use client"

import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { CircleAlertIcon, StarIcon, UnplugIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { getBrowserTimezone } from "@/features/contact-filter/lib/timezone"
import { useTimeDisplayFormat } from "@/features/workspaces/provider/workspace-display-settings-provider"
import {
  type ReviewHeaderConversation,
  useReviewVerdict,
} from "../hooks/use-review-verdict"
import { RECOMMENDATION_ICONS } from "../lib/review-thread"
import type { ConversationReviewResource } from "../schema/resource"
import { ReviewNotice, ReviewUnavailableNotice } from "./review-thread-parts"

const REVIEW_DATE_FORMAT = {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
} as const

const MAX_RATING = 5

type ReviewHeaderProps = {
  conversation: ReviewHeaderConversation
}

/**
 * The top of a review thread, from `conversation.review` only (the thread
 * makes no request of its own). Exactly one state shows: the skeleton while the
 * row has not carried its review (never the "unavailable" text then), the
 * unavailable notice when the review is known to be gone, or the review with
 * the notices that apply to it.
 */
export function ReviewHeader({ conversation }: ReviewHeaderProps) {
  const t = useTranslations()
  const { formatDateTime } = useTimeDisplayFormat()
  const verdict = useReviewVerdict(conversation)
  const review = conversation.review

  if (review === undefined) {
    return (
      <HeaderFrame>
        <Skeleton className="h-4 w-3/5" />
        <Skeleton className="h-3 w-4/5" />
      </HeaderFrame>
    )
  }
  if (review === null) {
    return (
      <HeaderFrame>
        <ReviewUnavailableNotice />
      </HeaderFrame>
    )
  }

  const isDeleted = review.deletedAt !== null
  const dateLabel = reviewDateLabel(review)
  const RecommendationIcon = review.recommendation
    ? RECOMMENDATION_ICONS[review.recommendation]
    : null
  return (
    <HeaderFrame>
      {verdict && RecommendationIcon && (
        <p className="flex min-w-0 items-start gap-1.5 font-semibold text-foreground text-sm">
          <RecommendationIcon
            aria-hidden
            className={cn(
              "mt-0.5 size-4 shrink-0",
              review.recommendation === "positive"
                ? "text-primary"
                : "text-destructive",
            )}
          />
          <span className="wrap-break-word min-w-0">{verdict}</span>
        </p>
      )}
      {review.rating !== null && <Stars rating={review.rating} />}
      {review.text && (
        <p
          className={cn(
            "wrap-break-word whitespace-pre-line text-muted-foreground text-xs",
            isDeleted && "opacity-50",
          )}
        >
          {review.text}
        </p>
      )}
      <time
        className="text-[11px] text-muted-foreground"
        dateTime={dateLabel.date.toISOString()}
        suppressHydrationWarning
      >
        {t(dateLabel.key, {
          date: formatDateTime(dateLabel.date, {
            ...REVIEW_DATE_FORMAT,
            // Browser zone, like the post date of a comment thread.
            timeZone: getBrowserTimezone(),
          }),
        })}
      </time>
      {isDeleted && (
        <ReviewNotice icon={CircleAlertIcon}>
          {t("reviews.deletedByReviewer")}
        </ReviewNotice>
      )}
      {!review.inboxConnected && (
        <ReviewNotice icon={UnplugIcon}>
          {t("reviews.inboxDisconnected")}
        </ReviewNotice>
      )}
      {!review.detailsReceived && (
        <ReviewNotice icon={CircleAlertIcon}>
          {t("reviews.detailsNotReceived")}
        </ReviewNotice>
      )}
    </HeaderFrame>
  )
}

/** "Reviewed" only when the review's own add was seen; otherwise the time it was first seen here (an edit's time is never the review's date). */
const reviewDateLabel = (
  review: ConversationReviewResource,
): { key: "reviews.reviewedOn" | "reviews.firstSeenOn"; date: Date } =>
  review.providerCreatedAt
    ? { key: "reviews.reviewedOn", date: new Date(review.providerCreatedAt) }
    : { key: "reviews.firstSeenOn", date: new Date(review.createdAt) }

function HeaderFrame({ children }: { children: ReactNode }) {
  const t = useTranslations()
  return (
    <section
      aria-label={t("reviews.headerLabel")}
      className="flex min-w-0 flex-col gap-1 border-b py-3"
    >
      {children}
    </section>
  )
}

function Stars({ rating }: { rating: number }) {
  const t = useTranslations()
  return (
    <span
      aria-label={t("reviews.rating", { rating, max: MAX_RATING })}
      className="flex items-center gap-0.5"
      role="img"
    >
      {Array.from({ length: MAX_RATING }, (_, index) => (
        <StarIcon
          aria-hidden
          className={cn(
            "size-3.5",
            index < rating
              ? "fill-yellow-400 text-yellow-500"
              : "text-muted-foreground/40",
          )}
          // The five slots never reorder.
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed five stars
          key={index}
        />
      ))}
    </span>
  )
}
