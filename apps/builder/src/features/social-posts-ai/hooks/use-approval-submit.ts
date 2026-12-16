"use client"

import { useMutation } from "@tanstack/react-query"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { refusalIssues } from "@/features/social-posts/hooks/use-composer-submit"
import { approvalTimeToSend } from "@/features/social-posts/lib/approval"
import {
  type ComposerContent,
  type ComposerIssue,
  type ComposerPost,
  withoutTargetTimes,
} from "@/features/social-posts/lib/composer-state"
import { orpc } from "@/lib/orpc/query"
import type { FactsChange } from "../lib/approve-failure"
import { useApprovePost, useReportApprovalFailure } from "./use-approval"

/**
 * "Approve" in the composer, for a post an AI series wrote. It saves what the
 * person edited (content only: the planned time is not touched), then approves
 * the version just saved, so a person approves exactly what they see. It never
 * schedules or publishes by the ordinary routes: those answer 409
 * `approvalRequired` for a post waiting for a person. A changed product is
 * shown (`facts`) and the next press approves with `acknowledgeChanges`.
 *
 * `version` is the one the editor's content started from: the post as it
 * loaded, then each save this editor made (`onSaved`). A background refresh of
 * the post (someone else's edit) never moves it, so old content is refused
 * (409) instead of overwriting the newer edit.
 */
export const useApprovalSubmit = ({
  content,
  navigate,
  onSaved,
  socialPost,
  version,
  workspaceId,
}: {
  content: ComposerContent
  /** Leaves the page; the unsaved-edit guard's own `navigate`, so the guard's history entry is replaced. */
  navigate?: (href: string) => void
  /** The content was saved as this version, whether or not the approval then went through. */
  onSaved: (version: Date) => void
  socialPost: ComposerPost | undefined
  version: Date | undefined
  workspaceId: string
}) => {
  const t = useTranslations()
  const router = useRouter()
  const report = useReportApprovalFailure()
  const [facts, setFacts] = useState<FactsChange | null>(null)
  const [refusedIssues, setRefusedIssues] = useState<ComposerIssue[]>([])
  const saveContent = useMutation(
    orpc.socialPostsAPIs.privateUpdateSocialPostAPI.mutationOptions(),
  )
  const approve = useApprovePost(workspaceId)

  const run = async (picked: Date | undefined) => {
    if (!(socialPost && version)) {
      return
    }
    setRefusedIssues([])
    try {
      const saved = await saveContent.mutateAsync({
        ...withoutTargetTimes(content),
        id: socialPost.id,
        // The version the person's content came from: an edit or decision made in between is not overwritten.
        onlyIfUnchangedSince: version.toISOString(),
        workspaceId,
      })
      onSaved(saved.updatedAt)
      await approve.mutateAsync({
        acknowledgeChanges: facts ? true : undefined,
        expectedUpdatedAt: saved.updatedAt.toISOString(),
        id: socialPost.id,
        scheduledAt: approvalTimeToSend(saved, picked)?.toISOString(),
        workspaceId,
      })
      toast.success(t("composer.scheduled"))
      const list = `/space/${workspaceId}/posts`
      if (navigate) {
        navigate(list)
      } else {
        router.push(list)
      }
    } catch (error) {
      const failed = error instanceof Error ? error : new Error(String(error))
      const refused = refusalIssues(failed)
      if (refused) {
        setRefusedIssues(refused)
        toast.error(t("composer.publishRefused"))
        return
      }
      const failure = report(failed)
      if (failure.kind === "factsChanged") {
        setFacts(failure.facts)
      }
    }
  }

  return {
    approve: run,
    clearRefusedIssues: () => setRefusedIssues([]),
    facts,
    isApproving: saveContent.isPending || approve.isPending,
    refusedIssues,
  }
}
