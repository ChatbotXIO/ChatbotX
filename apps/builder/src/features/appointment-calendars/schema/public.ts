import {
  appointmentCalendarAvailabilityModel,
  appointmentCalendarReminderModel,
  createSelectSchema,
} from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { publicListRequest } from "@/lib/public-api/list"
import { appointmentCalendarResource } from "./resource"

// Public request/response schemas — `workspaceId` is never accepted from
// client input (it comes from the token's resolved workspace) and never
// echoed in a response; see `public-spec-operations.test.ts`'s full sweep.

// Explicit allow-list, not the whole row: every field picked here becomes a
// stable contract, so a new column added to the model does not leak until
// deliberately added here. `deletedAt` is internal bookkeeping and
// intentionally excluded.
export const appointmentCalendarPublicResource = appointmentCalendarResource
  .pick({
    id: true,
    name: true,
    description: true,
    active: true,
    timezone: true,
    durationMinutes: true,
    bufferAfterMinutes: true,
    locationType: true,
    locationDetail: true,
    scheduleWindowType: true,
    scheduleWindowConfig: true,
    maxAppointmentsPerUser: true,
    dailyLimitEnabled: true,
    maxPerDay: true,
    allowGroupMeeting: true,
    maxPerSlot: true,
    confirmationMessage: true,
    confirmationFlowId: true,
    cancellationFlowId: true,
    externalConnectionId: true,
    publicLinkSlug: true,
    createdAt: true,
    updatedAt: true,
  })
  .extend({
    publicUrl: z
      .string()
      .url()
      .describe(
        "The calendar's public page. Not a booking page yet; send `shortUrl` or `fullUrl` to let a contact book.",
      ),
    shortUrl: z
      .string()
      .describe(
        "Short personal booking link for a flow, broadcast or sequence message, `<short domain>/ap/{{appointment_code:<id>}}`: filled with a short code for each contact the message is sent to, and opens the booking picker signed for them (valid 24 hours after each send). The contact needs a direct conversation; the calendar must be active.",
      ),
    fullUrl: z
      .string()
      .describe(
        "The same booking link in full, `<app>/booking/picker?token={{appointment_token:<id>}}`: the booking token is signed for each contact the message is sent to (valid 24 hours). Use it where the token must end the URL, such as a Messenger template URL button; prefer `shortUrl` in text messages.",
      ),
  })
export type AppointmentCalendarPublicResource = z.infer<
  typeof appointmentCalendarPublicResource
>

export const listAppointmentCalendarsPublicRequest = publicListRequest.extend({
  search: z
    .string()
    .optional()
    .describe("Case-insensitive substring match against the calendar's name."),
})

const appointmentCalendarAvailabilityPublicResource = createSelectSchema(
  appointmentCalendarAvailabilityModel,
  {
    id: z.string(),
    calendarId: z.string(),
  },
).pick({
  id: true,
  weekday: true,
  startMinute: true,
  endMinute: true,
  createdAt: true,
  updatedAt: true,
})

const appointmentCalendarReminderPublicResource = createSelectSchema(
  appointmentCalendarReminderModel,
  {
    id: z.string(),
    calendarId: z.string(),
    flowId: z.string(),
  },
).pick({
  id: true,
  flowId: true,
  timingValue: true,
  timingUnit: true,
  createdAt: true,
  updatedAt: true,
})

export const appointmentCalendarForEditPublicResource =
  appointmentCalendarPublicResource.extend({
    availability: z.array(appointmentCalendarAvailabilityPublicResource),
    reminders: z.array(appointmentCalendarReminderPublicResource),
  })
export type AppointmentCalendarForEditPublicResource = z.infer<
  typeof appointmentCalendarForEditPublicResource
>

export const createAppointmentCalendarPublicResponse = z.object({
  id: z.string(),
})

export const appointmentCalendarIdPublicRequest = z.object({
  id: zodBigintAsString().describe(
    "Appointment calendar id. Get it from `appointmentCalendars.list`.",
  ),
})

export const setAppointmentCalendarActivePublicRequest = z.object({
  active: z
    .boolean()
    .describe("Whether the calendar should accept new bookings."),
})

export const getAppointmentCalendarAvailabilityPublicRequest = z.object({
  id: zodBigintAsString().describe(
    "Appointment calendar id. Get it from `appointmentCalendars.list`.",
  ),
  startDate: z.coerce
    .date()
    .describe("Start of the range to check for available slots."),
  endDate: z.coerce
    .date()
    .describe("End of the range to check for available slots."),
  contactId: zodBigintAsString()
    .optional()
    .describe(
      "Contact id to exclude their own existing bookings from the daily/per-user limits.",
    ),
})

export const appointmentCalendarAvailabilityPublicResponse = z.object({
  text: z.string(),
  slots: z.array(
    z.object({
      startAt: z.date(),
      endAt: z.date(),
    }),
  ),
})
