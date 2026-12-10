"use client"

import { ORPCError } from "@orpc/client"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useEffect, useRef } from "react"
import { toast } from "sonner"
import { useCanManageWorkspaceSettings } from "@/features/workspaces/provider/workspace-settings-access-provider"
import { orpc } from "@/lib/orpc/query"
import { clearStoredChoice, readStoredChoice } from "../integration-options"

const CHOICES_STALE_TIME_MS = 60 * 1000

/** The AI each Posts job uses, and what it can be changed to. */
export const useAiChoices = (workspaceId: string) =>
  useQuery(
    orpc.socialPostsAiAPIs.privateGetAiChoicesAPI.queryOptions({
      input: { workspaceId },
      staleTime: CHOICES_STALE_TIME_MS,
    }),
  )

export type AiChoices = NonNullable<ReturnType<typeof useAiChoices>["data"]>

/** Saves one job's AI, then refreshes the choices and the status that reports them (invariant 21). */
export const useUpdateAiChoice = (
  options: { notifyOnError: boolean } = { notifyOnError: true },
) => {
  const queryClient = useQueryClient()
  const t = useTranslations()
  return useMutation(
    orpc.socialPostsAiAPIs.privateUpdateAiChoicesAPI.mutationOptions({
      onError: () => {
        if (options.notifyOnError) {
          toast.error(t("socialPostsAi.aiInUse.saveError"))
        }
      },
      onSettled: () =>
        Promise.all([
          queryClient.invalidateQueries({
            queryKey: orpc.socialPostsAiAPIs.privateGetAiChoicesAPI.key(),
          }),
          queryClient.invalidateQueries({
            queryKey: orpc.socialPostsAiAPIs.privateGetStatusAPI.key(),
          }),
        ]),
    }),
  )
}

/**
 * The composer used to remember the AI in this browser
 * (`composer-ai-model:<workspaceId>`). Once the server's choices are known,
 * that value is moved to the server a single time, and only while the server
 * has no choice for writing yet (`onlyIfUnset`: a conditional write, so two
 * tabs doing it at once cannot overwrite a saved choice). A value that names
 * an integration that is gone is ignored. The browser copy is removed once the
 * server has answered; a lost connection keeps it for the next visit. Only a
 * member who can change the workspace's AI moves it: anyone else would be
 * refused (403) and keeps the browser copy untouched.
 */
export const useMoveBrowserChoice = (
  workspaceId: string,
  choices: AiChoices | undefined,
) => {
  const canChange = useCanManageWorkspaceSettings()
  const { mutateAsync } = useUpdateAiChoice({ notifyOnError: false })
  const handled = useRef(false)
  useEffect(() => {
    if (!(canChange && choices) || handled.current) {
      return
    }
    handled.current = true
    const stored = readStoredChoice(workspaceId)
    if (!stored) {
      return
    }
    const worthMoving =
      choices.write.source !== "saved" &&
      choices.write.options.some(
        (group) => group.integrationId === stored.integrationId,
      )
    if (!worthMoving) {
      clearStoredChoice(workspaceId)
      return
    }
    mutateAsync({
      ...stored,
      onlyIfUnset: true,
      task: "write",
      workspaceId,
    })
      .then(() => clearStoredChoice(workspaceId))
      .catch((error: unknown) => {
        if (error instanceof ORPCError) {
          clearStoredChoice(workspaceId)
        }
      })
  }, [canChange, choices, mutateAsync, workspaceId])
}
