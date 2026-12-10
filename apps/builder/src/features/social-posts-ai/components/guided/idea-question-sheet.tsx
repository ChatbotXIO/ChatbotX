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
import { MAX_AI_INPUT_CHARS } from "../../lib/limits"

/** A short question put before the AI writes: the first answer is needed, the second is optional. */
export const IdeaQuestionSheet = ({
  allowSkip,
  description,
  extraLabel,
  firstLabel,
  onClose,
  onSkip,
  onSubmit,
  open,
  title,
}: {
  allowSkip: boolean
  description?: string
  /** Label of the optional second answer; omit for a one-question sheet. */
  extraLabel?: string
  firstLabel: string
  onClose: () => void
  onSkip?: () => void
  onSubmit: (answers: string[]) => void
  open: boolean
  title: string
}) => {
  const t = useTranslations()
  const [first, setFirst] = useState("")
  const [extra, setExtra] = useState("")
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (first.trim()) {
      onSubmit([first, extra])
    }
  }
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) {
          onClose()
        }
      }}
      open={open}
    >
      <DialogContent className="sm:max-w-[480px]">
        <form className="space-y-3" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle className="font-bold text-xl leading-tight">
              {title}
            </DialogTitle>
            {description ? (
              <DialogDescription className="text-[13px] leading-normal">
                {description}
              </DialogDescription>
            ) : null}
          </DialogHeader>
          <div className="space-y-1.5">
            <span className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
              {firstLabel}
            </span>
            <Input
              aria-label={firstLabel}
              autoFocus
              className="h-11"
              maxLength={MAX_AI_INPUT_CHARS}
              onChange={(event) => setFirst(event.target.value)}
              value={first}
            />
          </div>
          {extraLabel ? (
            <div className="space-y-1.5">
              <span className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
                {extraLabel}
              </span>
              <Input
                aria-label={extraLabel}
                className="h-11"
                maxLength={MAX_AI_INPUT_CHARS}
                onChange={(event) => setExtra(event.target.value)}
                value={extra}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            {allowSkip ? (
              <Button onClick={onSkip} type="button" variant="outline">
                {t("socialPostsAi.guided.skip")}
              </Button>
            ) : null}
            <Button disabled={!first.trim()} type="submit">
              {t("socialPostsAi.guided.question.write")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
