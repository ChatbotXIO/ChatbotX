"use client"

import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { useTranslations } from "next-intl"
import { useId } from "react"
import {
  BULK_EDIT_KIND_KEYS,
  BULK_EDIT_KINDS,
  type BulkEditDraft,
  type BulkEditKind,
} from "../lib/ads-entity-bulk-edit"

const NAME_TOKEN = "{name}"

/** What to change and how: the operation picker and the fields of the picked one. */
export function AdsEntityBulkEditForm({
  draft,
  formId,
  onChange,
  onSubmit,
}: {
  draft: BulkEditDraft
  /** The id the dialog's submit button names to reach this form. */
  formId: string
  onChange: (next: BulkEditDraft) => void
  onSubmit: () => void
}) {
  const t = useTranslations()
  const baseId = useId()
  const set = (patch: Partial<BulkEditDraft>) =>
    onChange({ ...draft, ...patch })
  const field = (
    name: keyof Omit<BulkEditDraft, "kind">,
    label: string,
    options: { inputMode?: "decimal" | "numeric"; hint?: string } = {},
  ) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${baseId}-${name}`}>{label}</Label>
      <Input
        aria-describedby={options.hint ? `${baseId}-${name}-hint` : undefined}
        autoComplete="off"
        id={`${baseId}-${name}`}
        inputMode={options.inputMode}
        onChange={(event) => set({ [name]: event.target.value })}
        value={draft[name]}
      />
      {options.hint ? (
        <p
          className="text-muted-foreground text-xs"
          id={`${baseId}-${name}-hint`}
        >
          {options.hint}
        </p>
      ) : null}
    </div>
  )
  const shift = (
    <>
      <div className="grid grid-cols-2 gap-3">
        {field("days", t("ads.entity.bulkEdit.days"), { inputMode: "numeric" })}
        {field("hours", t("ads.entity.bulkEdit.hours"), {
          inputMode: "numeric",
        })}
      </div>
      <p className="text-muted-foreground text-xs">
        {t("ads.entity.bulkEdit.shiftHint")}
      </p>
    </>
  )
  const fields: Record<BulkEditKind, React.ReactNode> = {
    rename: field(
      "template",
      t("ads.entity.bulkEdit.template", { token: NAME_TOKEN }),
    ),
    findReplace: (
      <>
        {field("find", t("ads.entity.bulkEdit.find"))}
        {field("replace", t("ads.entity.bulkEdit.replace"))}
      </>
    ),
    setBudget: field("amount", t("ads.entity.bulkEdit.amount"), {
      inputMode: "decimal",
    }),
    changeBudgetPercent: field("percent", t("ads.entity.bulkEdit.percent"), {
      inputMode: "decimal",
    }),
    shiftStart: shift,
    shiftEnd: shift,
  }
  return (
    <form
      className="flex flex-col gap-3"
      id={formId}
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${baseId}-kind`}>
          {t("ads.entity.bulkEdit.operation")}
        </Label>
        <select
          className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          id={`${baseId}-kind`}
          onChange={(event) =>
            set({ kind: event.target.value as BulkEditKind })
          }
          value={draft.kind}
        >
          {BULK_EDIT_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {t(BULK_EDIT_KIND_KEYS[kind])}
            </option>
          ))}
        </select>
      </div>
      {fields[draft.kind]}
    </form>
  )
}
