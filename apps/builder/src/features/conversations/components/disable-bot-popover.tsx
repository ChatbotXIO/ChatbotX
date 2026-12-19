"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import type { BotPauseDuration } from "@chatbotx.io/utils/conversation"
import { BotIcon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useId, useState } from "react"
import { toast } from "sonner"
import { disableBotAction } from "../actions/disable-bot.action"
import { useCacheBotStates } from "../hooks/use-cache-bot-states"
import type { ConversationResource } from "../schema/resource"
import {
  BotPauseDurationField,
  isBotPauseDurationValid,
} from "./bot-pause-duration-field"

/**
 * The inbox's "Bot is active" bar: opens a small panel to choose how long the
 * bot stays off, then turns it off for this conversation.
 */
export function DisableBotPopover({
  conversation,
  workspaceId,
}: {
  conversation: ConversationResource
  workspaceId: string
}) {
  const t = useTranslations()
  const fieldId = useId()
  const [open, setOpen] = useState(false)
  const [duration, setDuration] = useState<BotPauseDuration | undefined>()
  const cacheBotStates = useCacheBotStates()

  const { execute, isExecuting } = useAction(
    disableBotAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        cacheBotStates(data)
        setOpen(false)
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
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            className="shrink-0 rounded-none"
            disabled={isExecuting}
            variant="secondary"
          >
            <BotIcon />
            {t("messages.botIsActive")}
          </Button>
        }
      />
      <PopoverContent align="start" className="flex w-80 flex-col gap-3">
        <Label htmlFor={fieldId}>{t("botPauseDuration.label")}</Label>
        <BotPauseDurationField
          id={fieldId}
          onChange={setDuration}
          value={duration}
        />
        <Button
          disabled={isExecuting || !isDurationValid}
          onClick={() =>
            execute({ ids: [conversation.id], botPauseDuration: duration })
          }
          size="sm"
        >
          {isExecuting && <Loader2Icon className="animate-spin" />}
          {t("botPauseDuration.pause")}
        </Button>
      </PopoverContent>
    </Popover>
  )
}
