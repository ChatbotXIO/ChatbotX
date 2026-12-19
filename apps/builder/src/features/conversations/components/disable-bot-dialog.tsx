"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import type { BotPauseDuration } from "@chatbotx.io/utils/conversation"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { type ReactElement, useId, useState } from "react"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { disableBotAction } from "../actions/disable-bot.action"
import {
  BotPauseDurationField,
  isBotPauseDurationValid,
} from "./bot-pause-duration-field"

type DisableBotDialogProps = {
  trigger: ReactElement
  ids: string[]
  onSuccess?: () => void
}

export default function DisableBotDialog({
  trigger,
  ids,
  onSuccess,
}: DisableBotDialogProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const workspaceId = useWorkspaceId()
  const fieldId = useId()
  const [duration, setDuration] = useState<BotPauseDuration | undefined>()

  const { execute, isPending } = useAction(
    disableBotAction.bind(null, workspaceId),
    {
      onSuccess: () => {
        toast.success(
          t("messages.updatedSuccess", {
            feature: t("fields.conversation.label"),
          }),
        )
        setOpen(false)
        onSuccess?.()
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const isDurationValid = isBotPauseDurationValid(duration)

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={trigger} />

      <DialogContent className={"max-h-screen max-w-lg overflow-y-scroll"}>
        <DialogHeader>
          <DialogTitle>
            {t("messages.disableFeature", {
              feature: t("fields.conversation.label"),
            })}
          </DialogTitle>
          <DialogDescription>
            {t("messages.disableFeatureDescription", {
              feature: t("fields.conversation.label"),
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          <Label htmlFor={fieldId}>{t("botPauseDuration.label")}</Label>
          <BotPauseDurationField
            id={fieldId}
            onChange={setDuration}
            value={duration}
          />
        </div>

        <DialogFooter>
          <DialogClose
            render={
              <Button size="sm" variant="ghost">
                {t("actions.cancel")}
              </Button>
            }
          />

          <Button
            disabled={isPending || !isDurationValid}
            onClick={() => execute({ ids, botPauseDuration: duration })}
            size="sm"
          >
            {isPending && <Loader2Icon className="animate-spin" />}
            {t("actions.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
