"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon, PlayIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ComponentProps } from "react"

type RunTestButtonProps = ComponentProps<typeof Button> & {
  isRunning: boolean
}

/** Sends a step's request from its editor; a second click waits for the first. */
export const RunTestButton = ({
  isRunning,
  disabled = false,
  children,
  ...props
}: RunTestButtonProps) => (
  <Button
    disabled={disabled || isRunning}
    size="sm"
    type="button"
    variant="outline"
    {...props}
  >
    {isRunning ? (
      <Loader2Icon className="me-2 size-4 animate-spin" />
    ) : (
      <PlayIcon className="me-2 size-4" />
    )}
    {children}
  </Button>
)

type ResponseMetaProps = {
  /** Null when no HTTP answer came back. */
  statusCode: number | null
  durationMs: number
}

/** The HTTP status and how long the call took. */
export const ResponseMeta = ({ statusCode, durationMs }: ResponseMetaProps) => {
  const t = useTranslations()
  return (
    <div className="flex gap-2 font-medium">
      {statusCode === null ? null : (
        <span>
          {t("fields.statusCode.label")}: {statusCode}
        </span>
      )}
      <span>{durationMs}ms</span>
    </div>
  )
}
