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
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { PlanLine } from "../lib/plan-lines"

/**
 * "Change": the choice for one line: another idea (a paid AI call, made only
 * when the seller presses it) or leave the post out (it can be taken back).
 */
export const PlanChangeDialog = ({
  errorMessage,
  line,
  onClose,
  onReplace,
  onSkip,
  pending,
}: {
  errorMessage: string | null
  /** The line being changed; the dialog is closed when null. */
  line: PlanLine | null
  onClose: () => void
  onReplace: () => void
  onSkip: () => void
  pending: boolean
}) => {
  const t = useTranslations("socialPostsAi")
  const tActions = useTranslations("actions")
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || pending)) {
          onClose()
        }
      }}
      open={line !== null}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("plan.changeTitle")}</DialogTitle>
          <DialogDescription>{line?.idea.title}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Button
            className="h-auto min-h-8 pointer-coarse:min-h-11 w-full flex-col items-start gap-0.5 whitespace-normal py-2.5 text-start"
            disabled={pending}
            onClick={onReplace}
            type="button"
            variant="outline"
          >
            <span className="flex items-center gap-2 font-semibold">
              {pending ? (
                <Loader2Icon aria-hidden className="size-4 animate-spin" />
              ) : null}
              {t("plan.anotherIdea")}
            </span>
            <span className="font-normal text-muted-foreground text-xs">
              {t("plan.anotherIdeaHint")}
            </span>
          </Button>
          <Button
            className="h-auto min-h-8 pointer-coarse:min-h-11 w-full flex-col items-start gap-0.5 whitespace-normal py-2.5 text-start"
            disabled={pending}
            onClick={onSkip}
            type="button"
            variant="outline"
          >
            <span className="font-semibold">{t("plan.skip")}</span>
            <span className="font-normal text-muted-foreground text-xs">
              {t("plan.skipHint")}
            </span>
          </Button>
        </div>
        {errorMessage ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            disabled={pending}
            onClick={onClose}
            type="button"
            variant="ghost"
          >
            {tActions("cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
