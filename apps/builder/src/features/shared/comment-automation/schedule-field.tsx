"use client"

import { TimeField } from "@chatbotx.io/ui/components/form/time-field"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useTranslations } from "next-intl"
import { useId } from "react"
import { useFormContext, useWatch } from "react-hook-form"

const DEFAULT_START = "07:00"
const DEFAULT_END = "22:00"

/**
 * The daily active window (`startTime`/`endTime`, `HH:mm` in the workspace
 * timezone). Off writes `null` to both — "always on" — rather than leaving
 * them out, because an update that omits them keeps the stored window.
 */
export function ScheduleField() {
  const t = useTranslations("commentAutomation.schedule")
  const switchId = useId()
  const { control, setValue } = useFormContext()
  const startTime = useWatch({ control, name: "startTime" })
  const endTime = useWatch({ control, name: "endTime" })
  const enabled = Boolean(startTime || endTime)

  const toggle = (on: boolean) => {
    const options = { shouldDirty: true, shouldValidate: true }
    setValue("startTime", on ? DEFAULT_START : null, options)
    setValue("endTime", on ? DEFAULT_END : null, options)
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Switch checked={enabled} id={switchId} onCheckedChange={toggle} />
        <Label htmlFor={switchId}>{t("enabled")}</Label>
      </div>
      {enabled && (
        <>
          <div className="flex w-full items-end gap-2">
            <div className="flex-1">
              <TimeField label={t("startTime")} name="startTime" required />
            </div>
            <span className="mb-2 text-muted-foreground">-</span>
            <div className="flex-1">
              <TimeField label={t("endTime")} name="endTime" required />
            </div>
          </div>
          <p className="text-muted-foreground text-sm">{t("hint")}</p>
        </>
      )}
    </div>
  )
}
