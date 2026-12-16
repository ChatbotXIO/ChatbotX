"use client"

import { toSafeWebUrl } from "@chatbotx.io/utils/web-url"
import { ExternalLinkIcon } from "lucide-react"
import { useTranslations } from "next-intl"

/**
 * The web pages the AI wrote a draft from: for the seller to check, folded
 * away and saying that they are never published with the post.
 */
export const DraftSources = ({
  sources,
}: {
  sources: readonly { title: string; url: string }[]
}) => {
  const t = useTranslations("socialPostsAi.research")
  if (sources.length === 0) {
    return null
  }
  return (
    <details className="rounded-lg border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("sourcesTitle", { count: sources.length })}
        <span className="block ps-4 font-normal text-muted-foreground text-xs">
          {t("sourcesNote")}
        </span>
      </summary>
      <ul className="space-y-0.5 pt-1">
        {sources.map((source) => (
          <li key={source.url}>
            <a
              className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
              href={toSafeWebUrl(source.url) ?? undefined}
              rel="noopener noreferrer nofollow"
              target="_blank"
            >
              {source.title}
              <ExternalLinkIcon aria-hidden className="size-3" />
            </a>
          </li>
        ))}
      </ul>
    </details>
  )
}
