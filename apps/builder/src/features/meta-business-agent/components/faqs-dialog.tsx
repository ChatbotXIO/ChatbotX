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
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useQuery } from "@tanstack/react-query"
import { PencilIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { useKnowledgeDraft } from "../hooks/use-knowledge-draft"
import {
  getErrorCode,
  type KnownErrorCode,
  useMetaBusinessAgentErrorMessage,
} from "../lib/error-message"
import { MAX_INFO_LENGTH, MAX_QUESTION_LENGTH } from "../schema/knowledge"
import {
  ConfirmRemoveDialog,
  type RemovalTarget,
} from "./confirm-remove-dialog"

type FaqsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
}

type Draft = { id: string | null; question: string; answer: string }

const CONTENT_REJECTED_CODE: KnownErrorCode = "metaBusinessAgentContentRejected"
const EMPTY_DRAFT: Draft = { id: null, question: "", answer: "" }

/** List, add, edit and delete the agent's FAQs; every change is saved to Meta right away. */
export function FaqsDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
}: FaqsDialogProps) {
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
    section: "faqs",
    emptyDraft: EMPTY_DRAFT,
    create: orpc.metaBusinessAgentAPIs.createFaq.mutationOptions(),
    update: orpc.metaBusinessAgentAPIs.updateFaq.mutationOptions(),
    remove: orpc.metaBusinessAgentAPIs.deleteFaq.mutationOptions(),
    removedId: (variables) => variables.faqId,
    errorText: (failure) =>
      getErrorCode(failure) === CONTENT_REJECTED_CODE
        ? t("metaBusinessAgent.faqs.contentRejected")
        : null,
    onOpenChange,
  })
  const [removing, setRemoving] = useState<RemovalTarget | null>(null)
  const faqs = useQuery(
    orpc.metaBusinessAgentAPIs.listFaqs.queryOptions({
      enabled: open,
      input: { workspaceId, inboxId },
    }),
  )

  const question = draft?.question.trim() ?? ""
  const answer = draft?.answer.trim() ?? ""
  const canSave = draft !== null && Boolean(question && answer) && !isBusy

  const save = () =>
    submit((current) => {
      const ids = { workspaceId, inboxId }
      if (current.id) {
        update.mutate({ ...ids, faqId: current.id, question, answer })
      } else {
        create.mutate({ ...ids, question, answer })
      }
    })

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="flex-row items-start justify-between gap-4 pr-8">
          <div className="flex flex-col gap-1">
            <DialogTitle>{t("metaBusinessAgent.faqs.title")}</DialogTitle>
            <DialogDescription>
              {t("metaBusinessAgent.faqs.description")}
            </DialogDescription>
          </div>
          <Button disabled={isBusy} onClick={startNew} size="sm" type="button">
            {t("metaBusinessAgent.faqs.add")}
          </Button>
        </DialogHeader>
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
              <Label htmlFor="mba-faq-question">
                {t("metaBusinessAgent.faqs.question")}
              </Label>
              <Input
                disabled={isBusy}
                id="mba-faq-question"
                maxLength={MAX_QUESTION_LENGTH}
                onChange={(event) => edit({ question: event.target.value })}
                value={draft.question}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="mba-faq-answer">
                {t("metaBusinessAgent.faqs.answer")}
              </Label>
              <Textarea
                disabled={isBusy}
                id="mba-faq-answer"
                maxLength={MAX_INFO_LENGTH}
                onChange={(event) => edit({ answer: event.target.value })}
                rows={3}
                value={draft.answer}
              />
            </div>
            <div className="flex justify-end gap-2">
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
        {faqs.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(faqs.error)}
          </p>
        ) : null}
        {faqs.data?.faqs.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("metaBusinessAgent.faqs.empty")}
          </p>
        ) : null}
        <ul className="space-y-1">
          {faqs.data?.faqs.map((faq) => (
            <li
              className="flex items-center gap-2 rounded-md border px-2 py-1.5"
              key={faq.id}
            >
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-sm">{faq.question}</p>
                <p className="line-clamp-1 text-muted-foreground text-xs">
                  {faq.answer}
                </p>
              </div>
              <Button
                aria-label={t("metaBusinessAgent.faqs.editQuestion")}
                disabled={isBusy}
                onClick={() =>
                  replaceDraft({
                    id: faq.id,
                    question: faq.question,
                    answer: faq.answer,
                  })
                }
                size="icon"
                type="button"
                variant="ghost"
              >
                <PencilIcon />
              </Button>
              <Button
                aria-label={t("metaBusinessAgent.faqs.deleteQuestion")}
                disabled={isBusy}
                onClick={() => setRemoving({ id: faq.id, name: faq.question })}
                size="icon"
                type="button"
                variant="ghost"
              >
                <Trash2Icon />
              </Button>
            </li>
          ))}
        </ul>
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <span className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.faqs.savedNote", {
              count: faqs.data?.faqs.length ?? 0,
            })}
          </span>
          <Button
            onClick={() => handleOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("metaBusinessAgent.done")}
          </Button>
        </DialogFooter>
        <ConfirmRemoveDialog
          onClose={() => setRemoving(null)}
          onConfirm={(faqId) => remove.mutate({ workspaceId, inboxId, faqId })}
          target={removing}
        />
      </DialogContent>
    </Dialog>
  )
}
