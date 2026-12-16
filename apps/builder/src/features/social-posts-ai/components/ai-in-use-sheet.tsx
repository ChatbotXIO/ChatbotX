"use client"

import { type PostAiTask, postAiTasks } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useCanManageWorkspaceSettings } from "@/features/workspaces/provider/workspace-settings-access-provider"
import {
  type AiChoices,
  useAiChoices,
  useUpdateAiChoice,
} from "../hooks/use-ai-choices"
import {
  integrationsPath,
  seedanceIntegrationPath,
} from "../lib/integrations-path"
import { AiChoiceEditor } from "./ai-choice-editor"
import { AiSheetContent } from "./ai-sheet-content"
import { LoadError } from "./load-error"
import { TASK_LABEL_KEYS, TASK_NEEDS_KEYS, voiceLabel } from "./task-labels"

/** Jobs with their own connect page; the rest connect on the Integrations list. */
const CONNECT_PATH: Partial<
  Record<PostAiTask, (workspaceId: string) => string>
> = { video: seedanceIntegrationPath }

type AiInUseSheetProps = {
  onOpenChange: (open: boolean) => void
  open: boolean
  /** The task the seller pressed "Change AI" on: the panel opens on it. */
  task?: PostAiTask
  workspaceId: string
}

const TaskRow = ({
  onChange,
  state,
  task,
  workspaceId,
}: {
  /** Absent: the member cannot change the workspace's AI, so the row only shows it. */
  onChange?: () => void
  state: AiChoices[PostAiTask]
  task: PostAiTask
  workspaceId: string
}) => {
  const t = useTranslations()
  const { current } = state
  const detail = current?.voice
    ? t("socialPostsAi.aiInUse.voiceName", {
        voice: current.voiceName ?? voiceLabel(current.voice),
      })
    : [current?.modelLabel, current?.resolution].filter(Boolean).join(" · ")
  return (
    <div className="flex min-h-[60px] items-center justify-between gap-3 border-b py-2 last:border-b-0">
      <span className="min-w-0">
        <span className="block text-muted-foreground text-xs">
          {t(TASK_LABEL_KEYS[task])}
        </span>
        {current ? (
          <>
            <b className="font-semibold text-foreground text-sm">
              {current.label}
            </b>
            <span className="text-muted-foreground text-xs"> · {detail}</span>
          </>
        ) : (
          <>
            <b className="font-semibold text-amber-700 text-sm dark:text-amber-400">
              {t("socialPostsAi.aiInUse.notConnected")}
            </b>
            <span className="text-muted-foreground text-xs">
              {" · "}
              {t(TASK_NEEDS_KEYS[task])}
            </span>
          </>
        )}
      </span>
      {current && onChange ? (
        <Button
          className="h-auto min-h-8 pointer-coarse:min-h-11 shrink-0 p-0 font-semibold"
          onClick={onChange}
          type="button"
          variant="link"
        >
          {t("socialPostsAi.aiInUse.change")}
        </Button>
      ) : null}
      {current ? null : (
        <Button
          className="h-auto min-h-8 pointer-coarse:min-h-11 shrink-0 p-0 font-semibold"
          nativeButton={false}
          render={
            <Link
              href={(CONNECT_PATH[task] ?? integrationsPath)(workspaceId)}
            />
          }
          variant="link"
        >
          {t("socialPostsAi.aiInUse.connect")}
        </Button>
      )}
    </div>
  )
}

/**
 * Which AI each Posts job uses (writing, drawing, voice-over, video), with a
 * way to change it: the body shared by the sheet and the Posts settings page.
 * The choice is the whole workspace's, so only a member who can manage its
 * settings (`superAdmin`, checked again by the server) sees the editor.
 */
export const AiInUsePanel = ({
  task = "write",
  workspaceId,
}: {
  task?: PostAiTask
  workspaceId: string
}) => {
  const t = useTranslations()
  const canChange = useCanManageWorkspaceSettings()
  const choices = useAiChoices(workspaceId)
  const update = useUpdateAiChoice()
  const [editing, setEditing] = useState<PostAiTask>(task)
  const editingState = choices.data?.[editing]
  return (
    <>
      {choices.isPending ? (
        <Skeleton className="h-64 w-full rounded-xl" />
      ) : null}
      {choices.isError ? <LoadError onRetry={() => choices.refetch()} /> : null}
      {choices.data ? (
        <>
          <div className="rounded-xl border bg-card px-3.5">
            {postAiTasks.map((task) => (
              <TaskRow
                key={task}
                onChange={canChange ? () => setEditing(task) : undefined}
                state={choices.data[task]}
                task={task}
                workspaceId={workspaceId}
              />
            ))}
          </div>
          {canChange ? null : (
            <p className="text-muted-foreground text-xs">
              {t("socialPostsAi.aiInUse.adminOnly")}
            </p>
          )}
          {canChange && editingState && editingState.options.length > 0 ? (
            <AiChoiceEditor
              isSaving={update.isPending}
              key={editing}
              onPick={(choice) =>
                update.mutate({ ...choice, task: editing, workspaceId })
              }
              state={editingState}
              task={editing}
              workspaceId={workspaceId}
            />
          ) : null}
        </>
      ) : null}
      <div className="flex min-h-8 pointer-coarse:min-h-11 items-center justify-between gap-3">
        <span className="text-muted-foreground text-xs">
          {t("socialPostsAi.aiInUse.onlyConnected")}
        </span>
        <Button
          className="h-auto min-h-8 pointer-coarse:min-h-11 shrink-0 p-0 font-semibold text-[13px]"
          nativeButton={false}
          render={<Link href={integrationsPath(workspaceId)} />}
          variant="link"
        >
          {t("socialPostsAi.aiInUse.connectMore")}
        </Button>
      </div>
    </>
  )
}

/** The AI in use as one bottom sheet on a phone, a centered dialog from `sm` up. */
export const AiInUseSheet = ({
  onOpenChange,
  open,
  task,
  workspaceId,
}: AiInUseSheetProps) => {
  const t = useTranslations()
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <AiSheetContent>
        <DialogHeader>
          <DialogTitle className="font-bold text-xl leading-tight">
            {t("socialPostsAi.aiInUse.title")}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-normal">
            {t("socialPostsAi.aiInUse.intro")}
          </DialogDescription>
        </DialogHeader>
        <AiInUsePanel task={task} workspaceId={workspaceId} />
        <div className="flex justify-end">
          <Button onClick={() => onOpenChange(false)} type="button">
            {t("socialPostsAi.aiInUse.done")}
          </Button>
        </div>
      </AiSheetContent>
    </Dialog>
  )
}
