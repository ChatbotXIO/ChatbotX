"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { MAX_OWN_DATES } from "@chatbotx.io/utils/post-occasions"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { RemoveDialog } from "@/features/social-posts/components/remove-dialog"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import {
  type OwnDateView,
  useDeleteOccasion,
  useOccasions,
  useSaveOccasion,
} from "../hooks/use-occasions"
import { AiSheetContent } from "./ai-sheet-content"
import { FieldName } from "./field-name"
import { LoadError } from "./load-error"

type Draft = {
  day: string
  id?: string
  month: string
  name: string
  repeatsYearly: boolean
  year: string
}

const EMPTY: Draft = {
  day: "",
  month: "",
  name: "",
  repeatsYearly: true,
  year: "",
}

const draftOf = (date: OwnDateView): Draft => ({
  day: String(date.day),
  id: date.id,
  month: String(date.month),
  name: date.name,
  repeatsYearly: date.repeatsYearly,
  year: date.year === null ? "" : String(date.year),
})

const pad = (value: number) => String(value).padStart(2, "0")

const numberOf = (text: string): number | null => {
  const value = Number(text)
  return text.trim() !== "" && Number.isInteger(value) ? value : null
}

/**
 * "The shop's own dates" (screen 19): the days AI writes about besides the
 * built-in ones. A list with Edit and Delete (Delete asks first) and one form
 * to add or change a date. One bottom sheet on a phone, a centered dialog
 * from `sm` up.
 */
export const OwnDatesSheet = ({
  onOpenChange,
  open,
  workspaceId,
}: {
  onOpenChange: (open: boolean) => void
  open: boolean
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi.occasions")
  const tCommon = useTranslations()
  const occasions = useOccasions(workspaceId, open)
  const save = useSaveOccasion()
  const remove = useDeleteOccasion()
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const day = numberOf(draft.day)
  const month = numberOf(draft.month)
  const year = numberOf(draft.year)
  const canSave =
    draft.name.trim() !== "" &&
    day !== null &&
    month !== null &&
    (draft.repeatsYearly || year !== null)
  const ownDates = occasions.data?.ownDates ?? []

  const submit = () => {
    if (!(canSave && day !== null && month !== null)) {
      return
    }
    save.mutate(
      {
        day,
        id: draft.id,
        month,
        name: draft.name.trim(),
        repeatsYearly: draft.repeatsYearly,
        workspaceId,
        ...(draft.repeatsYearly ? {} : { year }),
      },
      { onSuccess: () => setDraft(EMPTY) },
    )
  }

  const deleteDate = (date: OwnDateView) =>
    remove.mutate(
      { id: date.id, workspaceId },
      {
        onSuccess: () => {
          if (draft.id === date.id) {
            setDraft(EMPTY)
          }
          toast.success(t("deleted"))
        },
      },
    )

  const failure = save.error ?? remove.error
  // 409: at the limit; 422: a day the month does not have; anything else: a plain failure.
  const failureText = (error: unknown): string => {
    const code = errorCodeOf(error)
    if (code === "ownDatesLimitReached") {
      return t("limit", { max: MAX_OWN_DATES })
    }
    return code === "validation" ? t("dayError") : t("saveError")
  }
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <AiSheetContent>
        <DialogHeader>
          <DialogTitle className="font-bold text-xl leading-tight">
            {t("title")}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-normal">
            {t("intro")}
          </DialogDescription>
        </DialogHeader>
        {occasions.isPending ? (
          <Skeleton className="h-24 w-full rounded-xl" />
        ) : null}
        {occasions.isError ? (
          <LoadError onRetry={() => occasions.refetch()} />
        ) : null}
        {ownDates.length > 0 ? (
          <ul className="rounded-xl border bg-card px-3.5">
            {ownDates.map((date) => (
              <li
                className="flex min-h-[52px] items-center justify-between gap-2 border-b py-1 last:border-b-0"
                key={date.id}
              >
                <span className="min-w-0 text-sm">
                  <b className="font-semibold">
                    {pad(date.day)}/{pad(date.month)}
                  </b>
                  {" · "}
                  {date.name}
                  {" · "}
                  {date.repeatsYearly
                    ? t("yearly")
                    : t("onceIn", { year: String(date.year ?? "") })}
                </span>
                <span className="flex shrink-0">
                  <Button
                    className="h-auto min-h-8 pointer-coarse:min-h-11 p-2 font-semibold"
                    onClick={() => setDraft(draftOf(date))}
                    type="button"
                    variant="link"
                  >
                    {tCommon("actions.edit")}
                  </Button>
                  <RemoveDialog
                    busy={remove.isPending}
                    confirmLabel={tCommon("actions.delete")}
                    description={t("deleteDescription", { name: date.name })}
                    onConfirm={() => deleteDate(date)}
                    title={t("deleteTitle")}
                    triggerClassName="pointer-coarse:min-h-11"
                    triggerLabel={tCommon("actions.delete")}
                  />
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <h3 className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
            {draft.id ? t("changeDate") : t("addDate")}
          </h3>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <FieldName>{t("nameLabel")}</FieldName>
              <Input
                aria-label={t("nameLabel")}
                className="min-h-12"
                maxLength={60}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
                value={draft.name}
              />
            </div>
            <div className="w-20 shrink-0 space-y-1">
              <FieldName>{t("dayLabel")}</FieldName>
              <Input
                aria-label={t("dayLabel")}
                className="min-h-12"
                inputMode="numeric"
                max={31}
                min={1}
                onChange={(event) =>
                  setDraft({ ...draft, day: event.target.value })
                }
                type="number"
                value={draft.day}
              />
            </div>
            <div className="w-20 shrink-0 space-y-1">
              <FieldName>{t("monthLabel")}</FieldName>
              <Input
                aria-label={t("monthLabel")}
                className="min-h-12"
                inputMode="numeric"
                max={12}
                min={1}
                onChange={(event) =>
                  setDraft({ ...draft, month: event.target.value })
                }
                type="number"
                value={draft.month}
              />
            </div>
          </div>
          <div className="flex min-h-8 pointer-coarse:min-h-11 items-center justify-between gap-3">
            <span className="text-sm">{t("repeats")}</span>
            <Switch
              aria-label={t("repeats")}
              checked={draft.repeatsYearly}
              onCheckedChange={(repeatsYearly) =>
                setDraft({ ...draft, repeatsYearly })
              }
            />
          </div>
          {draft.repeatsYearly ? null : (
            <div className="space-y-1">
              <FieldName>{t("yearLabel")}</FieldName>
              <Input
                aria-label={t("yearLabel")}
                className="min-h-12"
                inputMode="numeric"
                onChange={(event) =>
                  setDraft({ ...draft, year: event.target.value })
                }
                type="number"
                value={draft.year}
              />
            </div>
          )}
          {failure ? (
            <p className="text-destructive text-sm" role="alert">
              {failureText(failure)}
            </p>
          ) : null}
          {ownDates.length >= MAX_OWN_DATES && !draft.id ? (
            <p className="text-muted-foreground text-xs">
              {t("limit", { max: MAX_OWN_DATES })}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button
              disabled={
                !canSave ||
                save.isPending ||
                (ownDates.length >= MAX_OWN_DATES && !draft.id)
              }
              type="submit"
            >
              {tCommon("actions.save")}
            </Button>
          </div>
        </form>
      </AiSheetContent>
    </Dialog>
  )
}
