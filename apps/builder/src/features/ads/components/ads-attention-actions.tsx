"use client"

import type { AttentionItem } from "@chatbotx.io/business/ads-attention/schema"
import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { ExternalLinkIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"

/**
 * What the seller can do about the items: "Reconnect" (the Connections page,
 * only for a member who manages Ads and not already there) and "Open Ads
 * Manager" only with the network's documented `fixUrl` (none is today, so no
 * link is ever guessed). Nothing when neither applies.
 */
export function AdsAttentionActions({
  items,
  reconnectHref,
}: {
  items: readonly Pick<AttentionItem, "id" | "kind" | "fixUrl">[]
  /** Null hides "Reconnect". */
  reconnectHref: string | null
}) {
  const t = useTranslations()
  const fixUrl = items.find((item) => item.fixUrl !== null)?.fixUrl ?? null
  const needsReconnect = items.some((item) => item.kind === "reconnect")
  if (!(fixUrl || (needsReconnect && reconnectHref))) {
    return null
  }
  return (
    <div className="flex shrink-0 flex-wrap gap-2">
      {needsReconnect && reconnectHref ? (
        <Link
          className={buttonVariants({ size: "sm", variant: "outline" })}
          href={reconnectHref}
        >
          {t("ads.overview.actions.reconnect")}
        </Link>
      ) : null}
      {fixUrl ? (
        <a
          className={buttonVariants({ size: "sm", variant: "outline" })}
          href={fixUrl}
          rel="noopener noreferrer"
          target="_blank"
        >
          <ExternalLinkIcon aria-hidden="true" />
          {t("ads.attention.openAdsManager")}
        </a>
      ) : null}
    </div>
  )
}
