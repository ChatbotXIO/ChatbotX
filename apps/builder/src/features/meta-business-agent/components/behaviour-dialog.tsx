"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import {
  type BehaviourDraft,
  buildBehaviourUpdate,
  draftFromResource,
  draftIssue,
} from "../lib/behaviour-draft"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import { BehaviourFields, BehaviourSummary } from "./behaviour-form-fields"
import { OptionalBadge } from "./optional-badge"

type BehaviourDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  canManage: boolean
}

/** Handover and follow-up: the settings change only when the admin saves. */
export function BehaviourDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  canManage,
}: BehaviourDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [edits, setEdits] = useState<BehaviourDraft | null>(null)
  const [error, setError] = useState<string | null>(null)

  const behaviour = useQuery(
    orpc.metaBusinessAgentAPIs.getBehaviour.queryOptions({
      enabled: open,
      input: { workspaceId, inboxId },
    }),
  )
  const update = useMutation({
    ...orpc.metaBusinessAgentAPIs.updateBehaviour.mutationOptions(),
    onSuccess: async () => {
      await invalidate("behaviour")
      toast.success(t("messages.savedSuccessfully"))
      setEdits(null)
      onOpenChange(false)
    },
    // The write may have reached Meta even though the call failed.
    onError: async (failure) => {
      setError(errorMessage(failure))
      await invalidate("behaviour")
    },
  })

  const resource = behaviour.data
  const base = resource ? draftFromResource(resource) : null
  const draft = edits ?? base
  const unknownIntervalSeconds =
    resource?.followUp.state === "on" && resource.followUp.delay === null
      ? resource.followUp.intervalSeconds
      : null
  const issue = base && draft ? draftIssue(base, draft) : null
  const patch = base && draft ? buildBehaviourUpdate(base, draft) : {}
  const canSave =
    Object.keys(patch).length > 0 && issue === null && !update.isPending

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setEdits(null)
      setError(null)
    }
    onOpenChange(next)
  }
  const edit = (change: Partial<BehaviourDraft>) => {
    if (draft) {
      setEdits({ ...draft, ...change })
      setError(null)
    }
  }
  const save = () => {
    setError(null)
    update.mutate({ workspaceId, inboxId, ...patch })
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {t("metaBusinessAgent.behaviour.title")}
            <OptionalBadge />
          </DialogTitle>
          <DialogDescription>
            {t("metaBusinessAgent.behaviour.description")}
          </DialogDescription>
        </DialogHeader>
        {behaviour.isPending ? <Skeleton className="h-64 w-full" /> : null}
        {behaviour.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(behaviour.error)}
          </p>
        ) : null}
        {draft && canManage ? (
          <BehaviourFields
            disabled={update.isPending}
            draft={draft}
            issue={issue}
            onChange={edit}
            unknownIntervalSeconds={unknownIntervalSeconds}
          />
        ) : null}
        {draft && !canManage ? (
          <>
            <BehaviourSummary
              draft={draft}
              unknownIntervalSeconds={unknownIntervalSeconds}
            />
            <p className="text-muted-foreground text-xs">
              {t("metaBusinessAgent.adminOnly")}
            </p>
          </>
        ) : null}
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            onClick={() => handleOpenChange(false)}
            type="button"
            variant="outline"
          >
            {canManage ? t("actions.cancel") : t("metaBusinessAgent.done")}
          </Button>
          {canManage ? (
            <Button disabled={!canSave} onClick={save} type="button">
              {t("actions.save")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
