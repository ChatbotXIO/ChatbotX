"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { DateTimePicker } from "@chatbotx.io/ui/components/ui/date-picker"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Loader2Icon } from "lucide-react"
import { useTimeZone, useTranslations } from "next-intl"
import { useState } from "react"
import { wallClockToInstant } from "@/components/calendar/calendar-grid"
import {
  MIN_SCHEDULE_LEAD_MINUTES,
  MIN_SCHEDULE_LEAD_MS,
} from "@/features/social-posts/lib/calendar-items"

const PICKER_FORMAT = "yyyy-MM-dd HH:mm"

/** "Pick another time": a new time for a post whose planned time passed, then it is approved at that time. */
export const PickTimeDialog = ({
  onConfirm,
  onOpenChange,
  open,
  pending,
}: {
  onConfirm: (at: Date) => void
  onOpenChange: (open: boolean) => void
  open: boolean
  pending: boolean
}) => {
  const t = useTranslations()
  const timezone = useTimeZone() ?? "UTC"
  const [draft, setDraft] = useState<Date | undefined>()
  const [pastError, setPastError] = useState(false)

  const confirm = () => {
    if (!draft) {
      return
    }
    const at = wallClockToInstant(draft, timezone)
    if (at.getTime() < Date.now() + MIN_SCHEDULE_LEAD_MS) {
      setPastError(true)
      return
    }
    onConfirm(at)
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("socialPostsAi.approval.pickTimeTitle")}</DialogTitle>
        </DialogHeader>
        <DateTimePicker
          disabled={{ before: new Date() }}
          displayFormat={{ hour24: PICKER_FORMAT }}
          granularity="minute"
          onChange={(value) => {
            setDraft(value)
            setPastError(false)
          }}
          placeholder={t("posts.calendar.pickTime")}
          value={draft}
        />
        {pastError ? (
          <p className="text-destructive text-sm" role="alert">
            {t("posts.calendar.errors.past", {
              minutes: MIN_SCHEDULE_LEAD_MINUTES,
            })}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            className="pointer-coarse:min-h-11"
            disabled={!draft || pending}
            onClick={confirm}
            size="sm"
            type="button"
          >
            {pending ? (
              <Loader2Icon aria-hidden className="animate-spin" />
            ) : null}
            {t("socialPostsAi.approval.pickTimeConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
