"use client"

import { LEAD_FORM_LINK_TEXT_MAX } from "@chatbotx.io/integration-messenger/lead-form-questions"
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
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon, PlusIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useMemo, useState } from "react"
import { toast } from "sonner"
import { FilterSelect } from "@/components/filter-select"
import { orpc } from "@/lib/orpc/query"
import {
  buildLeadFormInput,
  type DraftQuestion,
  isLeadFormDraftReady,
  LEAD_FORM_QUESTION_CHOICES,
  type LeadFormDraft,
  newDraftQuestion,
} from "../../lib/lead-form-draft"
import { leadErrorKey } from "../../lib/lead-view"

const QUESTION_LABEL_KEY = {
  FULL_NAME: "ads.leads.forms.create.questionType.FULL_NAME",
  FIRST_NAME: "ads.leads.forms.create.questionType.FIRST_NAME",
  LAST_NAME: "ads.leads.forms.create.questionType.LAST_NAME",
  EMAIL: "ads.leads.forms.create.questionType.EMAIL",
  PHONE: "ads.leads.forms.create.questionType.PHONE",
  CUSTOM: "ads.leads.forms.create.questionType.CUSTOM",
} as const

type Page = { integrationId: string; pageName: string }

function QuestionRow({
  index,
  onChange,
  onRemove,
  question,
}: {
  index: number
  onChange: (next: DraftQuestion) => void
  onRemove: () => void
  question: DraftQuestion
}) {
  const t = useTranslations()
  const labelId = useId()
  const optionsId = useId()
  return (
    <li className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-sm">
          {index + 1}. {t(QUESTION_LABEL_KEY[question.type])}
        </span>
        <Button
          aria-label={t("ads.leads.forms.create.removeQuestion", {
            number: index + 1,
          })}
          className="size-11"
          onClick={onRemove}
          size="icon"
          type="button"
          variant="ghost"
        >
          <Trash2Icon aria-hidden="true" className="size-4" />
        </Button>
      </div>
      {question.type === "CUSTOM" ? (
        <>
          <label className="text-muted-foreground text-xs" htmlFor={labelId}>
            {t("ads.leads.forms.create.customLabel")}
          </label>
          <Input
            className="min-h-11"
            id={labelId}
            maxLength={200}
            onChange={(event) =>
              onChange({ ...question, label: event.target.value })
            }
            value={question.label}
          />
          <label className="text-muted-foreground text-xs" htmlFor={optionsId}>
            {t("ads.leads.forms.create.customOptions")}
          </label>
          <Textarea
            id={optionsId}
            onChange={(event) =>
              onChange({ ...question, optionsText: event.target.value })
            }
            rows={3}
            value={question.optionsText}
          />
        </>
      ) : null}
    </li>
  )
}

/** The short wizard that makes a lead form: its questions, then the privacy policy and thank-you. */
export function AdsLeadFormCreateDialog({
  onOpenChange,
  open,
  pages,
  workspaceId,
}: {
  onOpenChange: (open: boolean) => void
  open: boolean
  pages: readonly Page[]
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const nameId = useId()
  const privacyUrlId = useId()
  const linkTextId = useId()
  const thankYouTitleId = useId()
  const thankYouBodyId = useId()
  const [step, setStep] = useState<"questions" | "after">("questions")
  const [draft, setDraft] = useState<LeadFormDraft>(() => ({
    integrationId: pages[0]?.integrationId ?? "",
    name: "",
    questions: [newDraftQuestion("FULL_NAME"), newDraftQuestion("EMAIL")],
    privacyUrl: "",
    linkText: "",
    thankYouTitle: "",
    thankYouBody: "",
  }))
  const change = (patch: Partial<LeadFormDraft>) =>
    setDraft((current) => ({ ...current, ...patch }))
  const pageOptions = useMemo(
    () =>
      pages.map((page) => ({
        value: page.integrationId,
        label: page.pageName,
      })),
    [pages],
  )
  const create = useMutation(
    orpc.adsAPI.createLeadForm.mutationOptions({
      onSuccess: () => {
        toast.success(t("ads.leads.forms.create.done"))
        onOpenChange(false)
        setStep("questions")
        change({ name: "" })
      },
      onError: (error) => toast.error(t(leadErrorKey(error))),
      onSettled: () =>
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() }),
    }),
  )
  const ready = isLeadFormDraftReady(draft)
  const submit = () => {
    const input = buildLeadFormInput(draft, {
      linkText: t("ads.leads.forms.create.defaultLinkText"),
      thankYouTitle: t("ads.leads.forms.create.defaultThankYouTitle"),
    })
    if (input) {
      create.mutate({ workspaceId, ...input })
    }
  }
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("ads.leads.forms.create.title")}</DialogTitle>
          <DialogDescription>
            {t(
              step === "questions"
                ? "ads.leads.forms.create.stepQuestions"
                : "ads.leads.forms.create.stepAfter",
            )}
          </DialogDescription>
        </DialogHeader>
        {step === "questions" ? (
          <div className="flex flex-col gap-4">
            {pages.length > 1 ? (
              <FilterSelect
                label={t("ads.leads.forms.create.page")}
                onChange={(value) => change({ integrationId: value })}
                options={pageOptions}
                value={draft.integrationId}
              />
            ) : null}
            <div className="flex flex-col gap-1.5">
              <label className="font-medium text-sm" htmlFor={nameId}>
                {t("ads.leads.forms.create.name")}
              </label>
              <Input
                className="min-h-11"
                id={nameId}
                maxLength={200}
                onChange={(event) => change({ name: event.target.value })}
                placeholder={t("ads.leads.forms.create.namePlaceholder")}
                value={draft.name}
              />
            </div>
            <ul className="flex flex-col gap-2">
              {draft.questions.map((question, index) => (
                <QuestionRow
                  index={index}
                  key={question.id}
                  onChange={(next) =>
                    change({
                      questions: draft.questions.map((current) =>
                        current.id === question.id ? next : current,
                      ),
                    })
                  }
                  onRemove={() =>
                    change({
                      questions: draft.questions.filter(
                        (current) => current.id !== question.id,
                      ),
                    })
                  }
                  question={question}
                />
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              {LEAD_FORM_QUESTION_CHOICES.map((type) => (
                <Button
                  className="min-h-11"
                  key={type}
                  onClick={() =>
                    change({
                      questions: [...draft.questions, newDraftQuestion(type)],
                    })
                  }
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <PlusIcon aria-hidden="true" className="size-4" />
                  {t(QUESTION_LABEL_KEY[type])}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label className="font-medium text-sm" htmlFor={privacyUrlId}>
                {t("ads.leads.forms.create.privacyUrl")}
              </label>
              <Input
                className="min-h-11"
                id={privacyUrlId}
                inputMode="url"
                onChange={(event) => change({ privacyUrl: event.target.value })}
                placeholder="https://"
                type="url"
                value={draft.privacyUrl}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="font-medium text-sm" htmlFor={linkTextId}>
                {t("ads.leads.forms.create.linkText")}
              </label>
              <Input
                className="min-h-11"
                id={linkTextId}
                maxLength={LEAD_FORM_LINK_TEXT_MAX}
                onChange={(event) => change({ linkText: event.target.value })}
                placeholder={t("ads.leads.forms.create.defaultLinkText")}
                value={draft.linkText}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="font-medium text-sm" htmlFor={thankYouTitleId}>
                {t("ads.leads.forms.create.thankYouTitle")}
              </label>
              <Input
                className="min-h-11"
                id={thankYouTitleId}
                maxLength={200}
                onChange={(event) =>
                  change({ thankYouTitle: event.target.value })
                }
                placeholder={t("ads.leads.forms.create.defaultThankYouTitle")}
                value={draft.thankYouTitle}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="font-medium text-sm" htmlFor={thankYouBodyId}>
                {t("ads.leads.forms.create.thankYouBody")}
              </label>
              <Textarea
                id={thankYouBodyId}
                maxLength={1000}
                onChange={(event) =>
                  change({ thankYouBody: event.target.value })
                }
                rows={3}
                value={draft.thankYouBody}
              />
            </div>
          </div>
        )}
        <DialogFooter>
          {step === "questions" ? (
            <>
              <Button
                onClick={() => onOpenChange(false)}
                type="button"
                variant="ghost"
              >
                {t("actions.cancel")}
              </Button>
              <Button
                disabled={
                  !(draft.name.trim() && draft.questions.length > 0) ||
                  draft.questions.some(
                    (question) =>
                      question.type === "CUSTOM" && !question.label.trim(),
                  )
                }
                onClick={() => setStep("after")}
                type="button"
              >
                {t("ads.leads.forms.create.next")}
              </Button>
            </>
          ) : (
            <>
              <Button
                onClick={() => setStep("questions")}
                type="button"
                variant="ghost"
              >
                {t("ads.leads.forms.create.back")}
              </Button>
              <Button
                disabled={!ready || create.isPending}
                onClick={submit}
                type="button"
              >
                {create.isPending ? (
                  <Loader2Icon
                    aria-hidden="true"
                    className="size-4 animate-spin motion-reduce:animate-none"
                  />
                ) : null}
                {t("ads.leads.forms.create.submit")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
