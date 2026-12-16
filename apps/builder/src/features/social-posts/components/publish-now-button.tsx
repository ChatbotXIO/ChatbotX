"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { Loader2Icon, SendIcon } from "lucide-react"
import { useTranslations } from "next-intl"

/** "Publish now": saves the post and publishes every destination in one call. */
export const PublishNowButton = ({
  disabled,
  isPending,
  onPublish,
  variant = "default",
  waitingFor = null,
}: {
  disabled: boolean
  isPending: boolean
  onPublish: () => void
  variant?: "default" | "outline"
  /** The kind of file the server is still optimizing: Publish now waits for it, and says so. */
  waitingFor?: "image" | "video" | null
}) => {
  const t = useTranslations()
  if (waitingFor) {
    return (
      <Tooltip>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a disabled button takes no focus, so its wrapper carries the tooltip */}
        <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
          <Button
            className="pointer-events-none"
            disabled
            tabIndex={-1}
            type="button"
            variant={variant}
          >
            <SendIcon />
            {t("composer.publishNow")}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {t("composer.mediaStatus.publishWait", { kind: waitingFor })}
        </TooltipContent>
      </Tooltip>
    )
  }
  return (
    <Button
      disabled={disabled || isPending}
      onClick={onPublish}
      type="button"
      variant={variant}
    >
      {isPending ? <Loader2Icon className="animate-spin" /> : <SendIcon />}
      {t("composer.publishNow")}
    </Button>
  )
}
