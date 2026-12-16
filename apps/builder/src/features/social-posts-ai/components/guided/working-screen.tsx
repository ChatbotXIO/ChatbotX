"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Progress } from "@chatbotx.io/ui/components/ui/progress"
import { useTranslations } from "next-intl"
import { AiFailureAlert } from "../ai-failure-alert"

const STAGES = ["idea", "write", "image", "time"] as const

/**
 * "AI is preparing your post": what it is doing, a way to stop, and, when it
 * fails, plain words with "Try again". The AI answers in one call, so the
 * stages are listed, not ticked off one by one.
 */
export const WorkingScreen = ({
  error,
  onRetry,
  onStop,
  workspaceId,
}: {
  /** Why the run stopped; `null` while it runs. */
  error: Error | null
  onRetry: () => void
  onStop: () => void
  workspaceId: string
}) => {
  const t = useTranslations()
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 px-5 pt-5 pb-5">
      <div className="flex items-center justify-between">
        <h2 className="font-bold text-xl">
          {t("socialPostsAi.guided.working.title")}
        </h2>
        <Button
          className="h-auto min-h-8 pointer-coarse:min-h-11 p-0 font-semibold text-[13px]"
          onClick={onStop}
          type="button"
          variant="link"
        >
          {t("socialPostsAi.guided.working.stop")}
        </Button>
      </div>
      {error ? (
        <AiFailureAlert
          error={error}
          onRetry={onRetry}
          workspaceId={workspaceId}
        />
      ) : (
        <>
          <Progress
            aria-label={t("socialPostsAi.guided.working.title")}
            value={null}
          />
          <ol className="space-y-2 rounded-xl bg-primary/10 px-3.5 py-3 text-[15px]">
            {STAGES.map((stage) => (
              <li key={stage}>{t(`socialPostsAi.guided.working.${stage}`)}</li>
            ))}
          </ol>
          <p className="text-muted-foreground text-xs">
            {t("socialPostsAi.guided.working.hint")}
          </p>
        </>
      )}
    </div>
  )
}
