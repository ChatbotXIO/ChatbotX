"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useTranslations } from "next-intl"
import { type FormEvent, useState } from "react"

/**
 * The gaps the AI left (`[PRICE]`) as amber buttons under the text. Tapping
 * one asks for the value; the answer replaces it in every destination.
 */
export const MissingFactChips = ({
  disabled,
  names,
  onSelect,
}: {
  disabled: boolean
  names: string[]
  onSelect: (name: string) => void
}) => {
  const t = useTranslations()
  if (names.length === 0) {
    return null
  }
  return (
    <ul
      aria-label={t("socialPostsAi.draft.missingList")}
      className="flex flex-wrap gap-2"
    >
      {names.map((name) => (
        <li key={name}>
          <button
            className="min-h-8 pointer-coarse:min-h-11 cursor-pointer rounded-lg border border-amber-500/60 border-dashed bg-amber-500/10 px-3 font-semibold text-[13px] text-amber-700 outline-none hover:bg-amber-500/15 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:text-amber-400"
            disabled={disabled}
            onClick={() => onSelect(name)}
            type="button"
          >
            {t("socialPostsAi.draft.missingChip", { name })}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Asks for the value of one missing fact; empty answers are not accepted. */
export const FillFactDialog = ({
  name,
  onApply,
  onClose,
}: {
  /** The fact being filled in; `null` keeps the dialog closed. */
  name: string | null
  onApply: (name: string, value: string) => void
  onClose: () => void
}) => {
  const t = useTranslations()
  const [value, setValue] = useState("")
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const answer = value.trim()
    if (name && answer) {
      onApply(name, answer)
      setValue("")
    }
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          setValue("")
          onClose()
        }
      }}
      open={name !== null}
    >
      <DialogContent className="sm:max-w-2xl">
        <form className="space-y-3" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle className="font-bold text-xl leading-tight">
              {t("socialPostsAi.draft.fillTitle", { name: name ?? "" })}
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-normal">
              {`[${name ?? ""}]`}
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label={name ?? ""}
            autoFocus
            className="h-11"
            onChange={(event) => setValue(event.target.value)}
            value={value}
          />
          <div className="flex justify-end">
            <Button disabled={!value.trim()} type="submit">
              {t("socialPostsAi.draft.fillApply")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
