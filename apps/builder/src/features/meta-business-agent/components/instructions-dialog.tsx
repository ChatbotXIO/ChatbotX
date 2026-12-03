"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useQuery } from "@tanstack/react-query"
import { PencilIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { useKnowledgeDraft } from "../hooks/use-knowledge-draft"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import { SUCCESS_PILL_CLASS, WARNING_PILL_CLASS } from "../lib/pill-classes"
import {
  type InstructionResource,
  MAX_INSTRUCTION_NAME_LENGTH,
  MAX_INSTRUCTIONS_LENGTH,
  MAX_WHEN_TO_USE_LENGTH,
} from "../schema/knowledge"
import {
  ConfirmRemoveDialog,
  type RemovalTarget,
} from "./confirm-remove-dialog"

type InstructionsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
}

type Draft = {
  id: string | null
  name: string
  whenToUse: string
  instructions: string
}

const EMPTY_DRAFT: Draft = {
  id: null,
  name: "",
  whenToUse: "",
  instructions: "",
}

type ReviewStatus = InstructionResource["reviewStatus"]

const REVIEW_PILLS: Record<
  ReviewStatus,
  { className?: string; variant?: "destructive"; labelKey: string }
> = {
  active: {
    className: SUCCESS_PILL_CLASS,
    labelKey: "metaBusinessAgent.instructions.status.active",
  },
  inReview: {
    className: WARNING_PILL_CLASS,
    labelKey: "metaBusinessAgent.instructions.status.inReview",
  },
  blocked: {
    variant: "destructive",
    labelKey: "metaBusinessAgent.instructions.status.blocked",
  },
}

/** List, add, edit and delete the agent's instructions (Meta reviews each one). */
export function InstructionsDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
}: InstructionsDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const {
    draft,
    error,
    isBusy,
    create,
    update,
    remove,
    replaceDraft,
    startNew,
    close,
    edit,
    submit,
    handleOpenChange,
  } = useKnowledgeDraft({
    section: "instructions",
    emptyDraft: EMPTY_DRAFT,
    create: orpc.metaBusinessAgentAPIs.createInstruction.mutationOptions(),
    update: orpc.metaBusinessAgentAPIs.updateInstruction.mutationOptions(),
    remove: orpc.metaBusinessAgentAPIs.deleteInstruction.mutationOptions(),
    removedId: (variables) => variables.instructionId,
    onOpenChange,
  })
  const [removing, setRemoving] = useState<RemovalTarget | null>(null)
  const list = useQuery(
    orpc.metaBusinessAgentAPIs.listInstructions.queryOptions({
      enabled: open,
      input: { workspaceId, inboxId },
    }),
  )

  const draftId = draft?.id ?? null
  const canSave =
    draft !== null &&
    Boolean(
      draft.name.trim() && draft.whenToUse.trim() && draft.instructions.trim(),
    ) &&
    !isBusy

  const save = () =>
    submit((current) => {
      const body = {
        workspaceId,
        inboxId,
        name: current.name.trim(),
        whenToUse: current.whenToUse.trim(),
        instructions: current.instructions.trim(),
      }
      if (current.id) {
        update.mutate({ ...body, instructionId: current.id })
      } else {
        create.mutate(body)
      }
    })

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="flex-row items-start justify-between gap-4 pr-8">
          <div className="flex flex-col gap-1">
            <DialogTitle>
              {t("metaBusinessAgent.instructions.title")}
            </DialogTitle>
            <DialogDescription>
              {t("metaBusinessAgent.instructions.description")}
            </DialogDescription>
          </div>
          <Button disabled={isBusy} onClick={startNew} size="sm" type="button">
            {t("metaBusinessAgent.instructions.add")}
          </Button>
        </DialogHeader>
        {list.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(list.error)}
          </p>
        ) : null}
        {list.data?.instructions.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("metaBusinessAgent.instructions.empty")}
          </p>
        ) : null}
        <ul className="space-y-1">
          {list.data?.instructions.map((item) => {
            const pill = REVIEW_PILLS[item.reviewStatus]
            return (
              <li
                className="flex items-center gap-2 rounded-md border px-2 py-1.5"
                key={item.id}
              >
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 truncate font-medium text-sm">
                    <span className="truncate">{item.name}</span>
                    <Badge className={pill.className} variant={pill.variant}>
                      {t(pill.labelKey)}
                    </Badge>
                  </p>
                  <p className="line-clamp-1 text-muted-foreground text-xs">
                    {t("metaBusinessAgent.instructions.when", {
                      text: item.whenToUse,
                    })}
                  </p>
                </div>
                <Button
                  aria-label={t("actions.edit")}
                  disabled={isBusy}
                  onClick={() =>
                    replaceDraft({
                      id: item.id,
                      name: item.name,
                      whenToUse: item.whenToUse,
                      instructions: item.instructions,
                    })
                  }
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <PencilIcon />
                </Button>
                <Button
                  aria-label={t("actions.delete")}
                  disabled={isBusy}
                  onClick={() => setRemoving({ id: item.id, name: item.name })}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <Trash2Icon />
                </Button>
              </li>
            )
          })}
        </ul>
        {draft ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault()
              if (canSave) {
                save()
              }
            }}
          >
            <div className="space-y-1">
              <Label htmlFor="mba-instruction-name">
                {t("metaBusinessAgent.instructions.name")}
              </Label>
              <Input
                disabled={isBusy}
                id="mba-instruction-name"
                maxLength={MAX_INSTRUCTION_NAME_LENGTH}
                onChange={(event) => edit({ name: event.target.value })}
                value={draft.name}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="mba-instruction-when">
                {t("metaBusinessAgent.instructions.whenToUse")}
              </Label>
              <Input
                disabled={isBusy}
                id="mba-instruction-when"
                maxLength={MAX_WHEN_TO_USE_LENGTH}
                onChange={(event) => edit({ whenToUse: event.target.value })}
                value={draft.whenToUse}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="mba-instruction-body">
                {t("metaBusinessAgent.instructions.body")}
              </Label>
              <Textarea
                disabled={isBusy}
                id="mba-instruction-body"
                maxLength={MAX_INSTRUCTIONS_LENGTH}
                onChange={(event) => edit({ instructions: event.target.value })}
                rows={5}
                value={draft.instructions}
              />
              <p className="text-muted-foreground text-xs">
                {t("metaBusinessAgent.instructions.personalDataHint")}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {draftId ? (
                <Button
                  className="text-destructive hover:text-destructive"
                  disabled={isBusy}
                  onClick={() =>
                    remove.mutate({
                      workspaceId,
                      inboxId,
                      instructionId: draftId,
                    })
                  }
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("actions.delete")}
                </Button>
              ) : null}
              <span className="flex-1" />
              <Button onClick={close} size="sm" type="button" variant="outline">
                {t("actions.cancel")}
              </Button>
              <Button disabled={!canSave} size="sm" type="submit">
                {t("actions.save")}
              </Button>
            </div>
          </form>
        ) : null}
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        <ConfirmRemoveDialog
          onClose={() => setRemoving(null)}
          onConfirm={(instructionId) =>
            remove.mutate({ workspaceId, inboxId, instructionId })
          }
          target={removing}
        />
      </DialogContent>
    </Dialog>
  )
}
