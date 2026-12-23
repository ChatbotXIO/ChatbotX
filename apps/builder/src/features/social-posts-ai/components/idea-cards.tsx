"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import { useQuery } from "@tanstack/react-query"
import { Loader2Icon, SparklesIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { ideasQueryOptions } from "../lib/ideas-query"
import { AiFailureAlert } from "./ai-failure-alert"
import { AiSuggestionCard } from "./ai-suggestion-card"

/**
 * Post ideas the seller asks for. Suggesting is a paid AI call, so nothing is
 * asked until the seller presses the button; one press is one call, and a
 * "Try again" or an empty answer asks again with a new key. The cards, the
 * loading state and the failure are the same on every screen that shows them.
 */
export const IdeaCards = ({
  count,
  destinationId,
  disabled = false,
  from,
  language,
  more = false,
  needsDescription,
  noteOf,
  onPick,
  workspaceId,
}: {
  /** How many ideas to show: the screen decides what fits. */
  count: number
  /** The page the post is for; omitted: the server picks one. */
  destinationId?: string
  disabled?: boolean
  /** What the seller sells, answered after the server asked for it. */
  from?: string
  /** The language the ideas are written in; `null` or none: the page's. */
  language?: string | null
  /** Offer "More ideas", which asks again without the ones shown. */
  more?: boolean
  /** Shown instead of ideas when the server needs a business description and `from` is not given. */
  needsDescription?: ReactNode
  noteOf?: (idea: PostIdea) => string | undefined
  onPick: (idea: PostIdea) => void
  workspaceId: string
}) => {
  const t = useTranslations()
  const [asked, setAsked] = useState(false)
  const [excluded, setExcluded] = useState<string[]>([])
  const [retry, setRetry] = useState<{ key: string; request: string } | null>(
    null,
  )
  // The key belongs to one request: "More ideas" or a new answer to the sell
  // question is a different request and must not replay it (server 422).
  const request = JSON.stringify([
    excluded,
    from ?? null,
    language ?? null,
    destinationId ?? null,
  ])
  const retryKey = retry?.request === request ? retry.key : undefined
  const ideas = useQuery(
    ideasQueryOptions({
      enabled: asked,
      input: {
        destination: destinationId,
        excludeTitles: excluded.length > 0 ? excluded : undefined,
        from: from ? { text: from } : undefined,
        idempotencyKey: retryKey,
        language: language ?? undefined,
        workspaceId,
      },
    }),
  )
  const askAgain = () => setRetry({ key: crypto.randomUUID(), request })
  const shown = (ideas.data?.ideas ?? []).slice(0, count)

  const suggestButton = (onClick: () => void) => (
    <Button
      className="self-start"
      disabled={disabled}
      onClick={onClick}
      size="sm"
      type="button"
      variant="outline"
    >
      <SparklesIcon aria-hidden />
      {t("socialPostsAi.suggestIdeas")}
    </Button>
  )

  if (!asked) {
    return suggestButton(() => setAsked(true))
  }
  if (ideas.isPending) {
    // The same grid as the ideas, so nothing jumps when they arrive.
    return (
      <div className="w-full space-y-2">
        <p
          className="flex items-center gap-2 text-muted-foreground text-sm"
          role="status"
        >
          <Loader2Icon aria-hidden className="size-4 animate-spin" />
          {t("socialPostsAi.suggestingIdeas")}
        </p>
        <div aria-busy className="grid gap-2 lg:grid-cols-2">
          {Array.from({ length: count }, (_, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholders
            <Skeleton className="h-[72px] w-full rounded-xl" key={index} />
          ))}
        </div>
      </div>
    )
  }
  if (ideas.isError) {
    return (
      <AiFailureAlert
        error={ideas.error}
        onRetry={askAgain}
        workspaceId={workspaceId}
      />
    )
  }
  if (needsDescription && ideas.data.needsBusinessDescription && !from) {
    return needsDescription
  }
  if (shown.length === 0) {
    // Nothing came back: the button stays, so the seller can ask again.
    return suggestButton(askAgain)
  }
  return (
    <div className="w-full space-y-2">
      <div className="fade-in-0 slide-in-from-bottom-1 grid animate-in gap-2 duration-300 motion-reduce:animate-none lg:grid-cols-2">
        {shown.map((idea) => (
          <AiSuggestionCard
            disabled={disabled}
            key={idea.id}
            note={noteOf?.(idea)}
            onSelect={() => onPick(idea)}
            sourceLabel={t(`socialPostsAi.guided.source.${idea.source}`)}
            title={idea.title}
          />
        ))}
      </div>
      {more ? (
        <Button
          className="self-start"
          disabled={disabled}
          onClick={() => setExcluded(shown.map((idea) => idea.title))}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("socialPostsAi.guided.step1.more")}
        </Button>
      ) : null}
    </div>
  )
}
