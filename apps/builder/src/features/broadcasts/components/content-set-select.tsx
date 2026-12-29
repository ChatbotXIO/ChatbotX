"use client"

import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { useId, useState } from "react"
import { ReplaceEditedDialog } from "./replace-edited-dialog"

/** The value of the "use each template's default set" choice. */
const DEFAULT_CHOICE = "__default__"

type ContentSetSelectProps = {
  label: string
  /** The set shown as chosen; undefined shows the default choice. */
  value: string | undefined
  options: { value: string; label: string }[]
  defaultLabel: string
  /** Cards whose hand-edited values choosing another set would replace. */
  editedCount: number
  onChange: (value: string | undefined) => void
}

/**
 * Picks a content set. Choosing one re-seeds the cards it applies to, so
 * when that would replace values the user typed by hand it asks first.
 */
export function ContentSetSelect({
  label,
  value,
  options,
  defaultLabel,
  editedCount,
  onChange,
}: ContentSetSelectProps) {
  const labelId = useId()
  const [pending, setPending] = useState<{ value: string | undefined } | null>(
    null,
  )
  const items = [{ value: DEFAULT_CHOICE, label: defaultLabel }, ...options]

  const choose = (raw: unknown) => {
    const next = raw === DEFAULT_CHOICE ? undefined : (raw as string)
    if (next === value) {
      return
    }
    if (editedCount > 0) {
      setPending({ value: next })
      return
    }
    onChange(next)
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label id={labelId}>{label}</Label>
      <Select
        items={items}
        onValueChange={choose}
        value={value ?? DEFAULT_CHOICE}
      >
        <SelectTrigger aria-labelledby={labelId} className="w-full">
          <SelectValue placeholder={defaultLabel} />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <ReplaceEditedDialog
        editedCount={editedCount}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending) {
            onChange(pending.value)
          }
          setPending(null)
        }}
        open={pending !== null}
      />
    </div>
  )
}
