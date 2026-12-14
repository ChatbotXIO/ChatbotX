"use client"

import type { StepType } from "@chatbotx.io/flow-config"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { InfoIcon, TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useWatch } from "react-hook-form"
import { channelLabel } from "@/features/inboxes/lib/channel-label"
import { adEventStepChannelNotice } from "../lib/ad-event-step-channels"

/**
 * Under an ad-event step: on an omnichannel (or unset) node, which contacts it
 * reports; on a channel it cannot run on (an older flow), that it is skipped.
 * Advisory only: publishing is never blocked.
 */
export function AdEventChannelNotice({
  stepType,
  channel,
  className,
  unsupportedOnly = false,
}: {
  stepType: StepType
  channel: string | null | undefined
  className?: string
  /** The canvas card shows only the warning; the editor also explains an omnichannel node. */
  unsupportedOnly?: boolean
}) {
  const t = useTranslations("flows.adEventChannel")
  const notice = adEventStepChannelNotice(stepType, channel)
  if (!notice || (unsupportedOnly && notice.kind !== "unsupported")) {
    return null
  }

  const unsupported = notice.kind === "unsupported"
  const Icon = unsupported ? TriangleAlertIcon : InfoIcon
  return (
    <p
      className={cn(
        "flex items-start gap-1.5 rounded-md px-2 py-1.5 text-xs",
        unsupported
          ? "bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
          : "bg-muted text-muted-foreground",
        className,
      )}
      data-slot="ad-event-channel-notice"
      role="status"
    >
      <Icon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      <span>
        {unsupported
          ? t("unsupported")
          : t("partial", {
              channels: notice.channels.map(channelLabel).join(", "),
            })}
      </span>
    </p>
  )
}

/** The editor's notice: the channel is read from the node form being edited. */
export function AdEventChannelEditorNotice({
  stepType,
}: {
  stepType: StepType
}) {
  const channel = useWatch({ name: "beforeStep.channel" }) as string | undefined
  return (
    <AdEventChannelNotice
      channel={channel}
      className="mb-3"
      stepType={stepType}
    />
  )
}
