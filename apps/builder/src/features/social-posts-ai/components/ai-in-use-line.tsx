"use client"

import type { PostAiTask } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useCanManageWorkspaceSettings } from "@/features/workspaces/provider/workspace-settings-access-provider"
import { useAiChoices, useMoveBrowserChoice } from "../hooks/use-ai-choices"
import { AiInUseSheet } from "./ai-in-use-sheet"
import { LoadError } from "./load-error"
import { voiceLabel } from "./task-labels"

/**
 * "In use: OpenAI · GPT-6 Luna · Change AI" under the step that spends an AI,
 * opening the "AI in use" sheet. Also moves the choice the released composer
 * kept in this browser to the server, once (see `useMoveBrowserChoice`).
 */
export const AiInUseLine = ({
  task,
  workspaceId,
}: {
  task: PostAiTask
  workspaceId: string
}) => {
  const t = useTranslations()
  const canChange = useCanManageWorkspaceSettings()
  const [open, setOpen] = useState(false)
  const choices = useAiChoices(workspaceId)
  useMoveBrowserChoice(workspaceId, choices.data)
  if (choices.isPending) {
    return <Skeleton className="h-5 w-56" />
  }
  if (choices.isError) {
    return <LoadError onRetry={() => choices.refetch()} />
  }
  const { current, replaced } = choices.data[task]
  const nameOf = (view: NonNullable<typeof current>) =>
    `${view.label} · ${
      view.voice
        ? t("socialPostsAi.aiInUse.voiceName", {
            voice: view.voiceName ?? voiceLabel(view.voice),
          })
        : view.modelLabel
    }`
  return (
    <div className="flex flex-col gap-0.5">
      <p className="flex flex-wrap items-center gap-x-1 text-muted-foreground text-xs">
        {current ? (
          <span>
            {t("socialPostsAi.aiInUse.line", { name: nameOf(current) })}
          </span>
        ) : (
          <span className="text-amber-700 dark:text-amber-400">
            {t("socialPostsAi.aiInUse.notConnected")}
          </span>
        )}
        {canChange ? (
          <Button
            className="h-auto min-h-8 pointer-coarse:min-h-11 p-0 font-semibold text-xs"
            onClick={() => setOpen(true)}
            type="button"
            variant="link"
          >
            {t("socialPostsAi.aiInUse.changeAi")}
          </Button>
        ) : null}
      </p>
      {current?.integrationId === "aiPlatform" && (
        <span className="text-muted-foreground text-xs">
          {t("aiPlatform.callBilling")}
        </span>
      )}
      {replaced && current ? (
        <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[13px] text-amber-700 leading-snug dark:text-amber-400">
          {t("socialPostsAi.aiInUse.replaced", { name: nameOf(current) })}
        </p>
      ) : null}
      {canChange ? (
        <AiInUseSheet
          onOpenChange={setOpen}
          open={open}
          task={task}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  )
}
