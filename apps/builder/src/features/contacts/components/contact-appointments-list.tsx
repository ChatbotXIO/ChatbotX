"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { CalendarClockIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ContactAppointmentResource } from "@/features/appointments/schema/resource"
import { useTimeDisplayFormat } from "@/features/workspaces/provider/workspace-display-settings-provider"

const statusVariant = (status: ContactAppointmentResource["status"]) =>
  status === "scheduled" ? "secondary" : "outline"

const statusLabelKey = {
  scheduled: "statuses.scheduled",
  cancelled: "statuses.cancelled",
} as const satisfies Record<ContactAppointmentResource["status"], string>

export const ContactAppointmentsList = ({
  appointments,
}: {
  appointments: ContactAppointmentResource[]
}) => {
  const t = useTranslations("appointments")
  const { formatDateTime } = useTimeDisplayFormat()

  if (appointments.length === 0) {
    return (
      <div className="px-2 text-muted-foreground text-sm">
        {t("messages.empty")}
      </div>
    )
  }

  return (
    <div className="grid gap-2 px-2 text-sm">
      {appointments.map((appointment) => (
        <a
          className="flex items-start gap-2 rounded-md border p-2 transition-colors hover:bg-muted"
          href={appointment.scheduleUrl}
          key={appointment.id}
          rel="noopener noreferrer"
          target="_blank"
        >
          <CalendarClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">
              {formatDateTime(new Date(appointment.startAt), {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: appointment.inviteeTimezone,
              })}
            </div>
            <div className="truncate text-muted-foreground">
              {appointment.calendarName}
            </div>
          </div>
          <Badge
            className="shrink-0"
            variant={statusVariant(appointment.status)}
          >
            {t(statusLabelKey[appointment.status])}
          </Badge>
        </a>
      ))}
    </div>
  )
}
