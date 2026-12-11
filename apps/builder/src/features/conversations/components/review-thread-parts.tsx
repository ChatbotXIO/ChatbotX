"use client"

import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { CircleAlertIcon, type LucideIcon, UnplugIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { useChatStore } from "@/features/chat/store/chat-store-provider"
import { useTenantSettings } from "@/features/tenant/tenant-settings-provider"
import { useReviewVerdict } from "../hooks/use-review-verdict"
import {
  RECOMMENDATION_ICONS,
  type ReviewComposerBlock,
} from "../lib/review-thread"

/** A state the thread reports, icon and text: always announced, never colour alone. */
export function ReviewNotice({
  children,
  className,
  icon: Icon,
}: {
  children: ReactNode
  className?: string
  icon: LucideIcon
}) {
  return (
    <p
      className={cn(
        "flex min-w-0 items-start gap-1.5 text-muted-foreground text-xs",
        className,
      )}
      role="status"
    >
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="wrap-break-word min-w-0">{children}</span>
    </p>
  )
}

/** The review the thread belongs to is gone. The product name is the tenant's, never a literal. */
export function ReviewUnavailableNotice() {
  const t = useTranslations()
  const { name: brand } = useTenantSettings()
  return (
    <ReviewNotice icon={CircleAlertIcon}>
      {t("reviews.unavailable", { brand })}
    </ReviewNotice>
  )
}

const COMPOSER_NOTICES: Record<
  Exclude<ReviewComposerBlock, "loading" | "unavailable">,
  {
    icon: LucideIcon
    messageKey:
      | "reviews.repliesClosed"
      | "reviews.inboxDisconnected"
      | "reviews.noContactInbox"
  }
> = {
  // The header already says the reviewer removed the review; this says what it means here.
  deleted: { icon: CircleAlertIcon, messageKey: "reviews.repliesClosed" },
  disconnected: { icon: UnplugIcon, messageKey: "reviews.inboxDisconnected" },
  noContactInbox: {
    icon: CircleAlertIcon,
    messageKey: "reviews.noContactInbox",
  },
}

/** Replaces the composer of a review thread that cannot be replied to; a skeleton while the review has not loaded, like the header. */
export function ReviewComposerNotice({
  block,
}: {
  block: ReviewComposerBlock
}) {
  const t = useTranslations()
  if (block === "loading") {
    return (
      <div className="px-4 py-6">
        <Skeleton className="h-4 w-3/5" />
      </div>
    )
  }
  if (block === "unavailable") {
    return (
      <div className="px-4 py-6">
        <ReviewUnavailableNotice />
      </div>
    )
  }
  const { icon, messageKey } = COMPOSER_NOTICES[block]
  return (
    <div className="px-4 py-6">
      <ReviewNotice icon={icon}>{t(messageKey)}</ReviewNotice>
    </div>
  )
}

/** Under a reply to the review itself that failed: Facebook may not take such replies from the product. */
export function ReviewRootReplyFailedNotice() {
  const t = useTranslations()
  const { name: brand } = useTenantSettings()
  return (
    <ReviewNotice icon={CircleAlertIcon}>
      {t("reviews.rootReplyFailed", { brand })}
    </ReviewNotice>
  )
}

/** The review message's own line in its bubble: "<name> recommends <Page>". Nothing when the provider gave no verdict. */
export function ReviewRootVerdict() {
  const conversation = useChatStore((state) =>
    state.conversations.find(({ id }) => id === state.activeConversationId),
  )
  const verdict = useReviewVerdict(
    conversation ?? { sourceId: null, contactInboxes: [] },
  )
  const recommendation = conversation?.review?.recommendation
  if (!(verdict && recommendation)) {
    return null
  }
  const Icon = RECOMMENDATION_ICONS[recommendation]
  return (
    <p className="mb-1 flex items-start gap-1.5 font-semibold">
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="wrap-break-word min-w-0">{verdict}</span>
    </p>
  )
}
