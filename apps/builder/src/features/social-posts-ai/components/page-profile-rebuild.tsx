"use client"

import { PAGE_PROFILE_REBUILD_COOLDOWN_MS } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { useNow } from "@/hooks/use-now"
import { usePostsAiErrorMessage } from "../hooks/use-posts-ai-error-message"
import { AiConnectLink } from "./ai-connect-link"

const MS_PER_MINUTE = 60_000

/** What the seller reads when a re-read is refused or fails: the cooldown in plain words, else the AI's message. */
const useRebuildErrorMessage = (): ((error: unknown) => string) => {
  const t = useTranslations()
  const errorMessage = usePostsAiErrorMessage()
  return (error) =>
    errorCodeOf(error) === "pageProfileRebuildTooSoon"
      ? t("socialPostsAi.pageProfile.rebuildTooSoon", {
          minutes: PAGE_PROFILE_REBUILD_COOLDOWN_MS / MS_PER_MINUTE,
        })
      : errorMessage(errorCodeOf(error))
}

/** The page's own "Read now" row, shown while it has never been read. */
export const NotReadBanner = ({
  error,
  isPending,
  onRead,
  readOnly,
  workspaceId,
}: {
  error: unknown
  isPending: boolean
  onRead: () => void
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const rebuildErrorMessage = useRebuildErrorMessage()
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted px-3 py-2.5">
      <p className="text-[13px] leading-snug">
        {t("socialPostsAi.pageProfile.notRead")}
      </p>
      <Button
        disabled={readOnly || isPending}
        onClick={onRead}
        type="button"
        variant="outline"
      >
        {isPending ? (
          <Loader2Icon aria-hidden className="animate-spin" />
        ) : null}
        {t("socialPostsAi.pageProfile.readNow")}
      </Button>
      {error ? (
        <p
          className="flex basis-full flex-wrap items-center gap-2 text-muted-foreground text-xs"
          role="alert"
        >
          {rebuildErrorMessage(error)}
          <AiConnectLink code={errorCodeOf(error)} workspaceId={workspaceId} />
        </p>
      ) : null}
    </div>
  )
}

/** "Updated 3 minutes ago" and the re-read button, with the note on why it is slow, failed or cooling down. */
export const RebuildFooter = ({
  builtAt,
  error,
  isPending,
  isReading,
  onRebuild,
  readOnly,
  refreshFailed,
  slow,
  workspaceId,
}: {
  builtAt: Date | null | undefined
  error: unknown
  isPending: boolean
  isReading: boolean
  onRebuild: () => void
  readOnly: boolean
  refreshFailed: boolean
  slow: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const nowMs = useNow()
  const rebuildErrorMessage = useRebuildErrorMessage()

  // The cooldown ends by itself: the effect owns the flag, so a `builtAt`
  // that arrives after its window never leaves the button disabled.
  const cooldownEnd = builtAt
    ? builtAt.getTime() + PAGE_PROFILE_REBUILD_COOLDOWN_MS
    : 0
  const [coolingDown, setCoolingDown] = useState(false)
  useEffect(() => {
    const remaining = cooldownEnd - Date.now()
    setCoolingDown(remaining > 0)
    if (remaining <= 0) {
      return
    }
    const timer = setTimeout(() => setCoolingDown(false), remaining)
    return () => clearTimeout(timer)
  }, [cooldownEnd])

  const note = (() => {
    if (error) {
      return rebuildErrorMessage(error)
    }
    if (refreshFailed) {
      return t("socialPostsAi.pageProfile.refreshFailed")
    }
    if (isReading && slow) {
      return t("socialPostsAi.pageProfile.slow")
    }
    return coolingDown
      ? t("socialPostsAi.pageProfile.rebuildTooSoon", {
          minutes: PAGE_PROFILE_REBUILD_COOLDOWN_MS / MS_PER_MINUTE,
        })
      : null
  })()
  return (
    <footer className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t bg-background py-3">
      <Button
        aria-busy={isReading || isPending}
        className="pointer-coarse:min-h-11"
        disabled={readOnly || isReading || isPending || coolingDown}
        onClick={onRebuild}
        size="sm"
        type="button"
        variant="outline"
      >
        {(isReading && !slow) || isPending ? (
          <Loader2Icon aria-hidden className="animate-spin" />
        ) : null}
        {isReading || isPending
          ? t("socialPostsAi.pageProfile.rebuilding")
          : t("socialPostsAi.pageProfile.rebuild")}
      </Button>
      <span className="text-muted-foreground text-xs">
        {builtAt
          ? t("socialPostsAi.pageProfile.updated", {
              time: format.relativeTime(builtAt, new Date(nowMs)),
            })
          : null}
      </span>
      {note ? (
        <p
          className="flex basis-full flex-wrap items-center gap-2 text-muted-foreground text-xs"
          role={error || refreshFailed ? "alert" : undefined}
        >
          {note}
          <AiConnectLink code={errorCodeOf(error)} workspaceId={workspaceId} />
        </p>
      ) : null}
    </footer>
  )
}
