import {
  appointmentCalendarService,
  appointmentService,
  resolveTenantSettings,
} from "@chatbotx.io/business"
import {
  possibleErrorsOnCreatingAppointmentCalendar,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingAppointmentCalendar,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { publicListResponse } from "@/lib/public-api/list"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { buildCalendarFullUrl, buildCalendarShortUrl } from "../lib/booking-url"
import {
  createAppointmentCalendarRequest,
  updateAppointmentCalendarRequest,
} from "../schema/action"
import {
  appointmentCalendarAvailabilityPublicResponse,
  appointmentCalendarForEditPublicResource,
  appointmentCalendarIdPublicRequest,
  appointmentCalendarPublicResource,
  createAppointmentCalendarPublicResponse,
  getAppointmentCalendarAvailabilityPublicRequest,
  listAppointmentCalendarsPublicRequest,
  setAppointmentCalendarActivePublicRequest,
} from "../schema/public"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("appointments")

const tags = ["Appointment Calendars"]

const withPublicUrl = <T extends { id: string; publicLinkSlug: string }>(
  calendar: T,
  appUrl: string,
) => ({
  ...calendar,
  publicUrl: new URL(`/booking/${calendar.publicLinkSlug}`, appUrl).toString(),
  shortUrl: buildCalendarShortUrl(calendar.id),
  fullUrl: buildCalendarFullUrl(appUrl, calendar.id),
})

export const appointmentCalendarsPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/appointment-calendars",
      summary: "List appointment calendars",
      description:
        "Use this to find calendar ids before inspecting one with `appointmentCalendars.get` or checking slots with `appointmentCalendars.getAvailability`. Returns calendars in this workspace.",
      tags,
    })
    .input(listAppointmentCalendarsPublicRequest)
    .output(publicListResponse(appointmentCalendarPublicResource))
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const [{ data, pageCount }, { appUrl }] = await Promise.all([
        appointmentCalendarService.list({
          ...input,
          workspaceId: context.workspace.id,
        }),
        resolveTenantSettings({ workspaceId: context.workspace.id }),
      ])
      return {
        data: data.map((calendar) => withPublicUrl(calendar, appUrl)),
        pageCount,
      }
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/appointment-calendars/{id}",
      summary: "Get appointment calendar",
      description:
        "Returns the calendar's full configuration including its availability intervals and reminders.",
      tags,
    })
    .input(appointmentCalendarIdPublicRequest)
    .output(appointmentCalendarForEditPublicResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const [calendar, { appUrl }] = await Promise.all([
        appointmentCalendarService.getForEdit({
          workspaceId: context.workspace.id,
          id: input.id,
        }),
        resolveTenantSettings({ workspaceId: context.workspace.id }),
      ])
      return withPublicUrl(calendar, appUrl)
    }),

  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/appointment-calendars",
      summary: "Create appointment calendar",
      description:
        "Creates a new calendar with default settings. Use the update endpoint to configure duration, availability, and reminders.",
      successStatus: 201,
      tags,
    })
    .input(createAppointmentCalendarRequest)
    .output(createAppointmentCalendarPublicResponse)
    .errors(possibleErrorsOnCreatingAppointmentCalendar)
    .handler(async ({ context, input }) => {
      const id = await appointmentCalendarService.create({
        workspaceId: context.workspace.id,
        name: input.name,
      })
      return { id }
    }),

  update: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/appointment-calendars/{id}",
      summary: "Update appointment calendar",
      description:
        "Replaces an existing calendar's full configuration (duration, availability, buffers, reminders). Call `appointmentCalendars.get` to inspect current values first.",
      tags,
      successStatus: 204,
    })
    .input(
      updateAppointmentCalendarRequest.and(appointmentCalendarIdPublicRequest),
    )
    .errors(possibleErrorsOnMutatingAppointmentCalendar)
    .handler(async ({ context, input }) => {
      const { id, ...data } = input
      await appointmentCalendarService.update({
        workspaceId: context.workspace.id,
        id,
        ...data,
        scheduleWindowType: data.scheduleWindowConfig.scheduleWindowType,
      })
    }),

  setActive: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/appointment-calendars/{id}/active",
      summary: "Activate or deactivate appointment calendar",
      description:
        "Toggles whether a calendar accepts new bookings via `appointments.book`, without changing its configuration.",
      tags,
      successStatus: 204,
    })
    .input(
      setAppointmentCalendarActivePublicRequest.and(
        appointmentCalendarIdPublicRequest,
      ),
    )
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await appointmentCalendarService.setActive({
        workspaceId: context.workspace.id,
        id: input.id,
        active: input.active,
      })
    }),

  duplicate: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/appointment-calendars/{id}/duplicate",
      summary: "Duplicate appointment calendar",
      description:
        "Copies an existing calendar's configuration into a new calendar. Use `appointmentCalendars.update` afterward to adjust the copy.",
      successStatus: 201,
      tags,
    })
    .input(appointmentCalendarIdPublicRequest)
    .output(createAppointmentCalendarPublicResponse)
    .errors(possibleErrorsOnMutatingAppointmentCalendar)
    .handler(async ({ context, input }) => {
      const id = await appointmentCalendarService.duplicate({
        workspaceId: context.workspace.id,
        id: input.id,
      })
      return { id }
    }),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/appointment-calendars/{id}",
      summary: "Delete appointment calendar",
      description:
        "Permanently deletes a calendar. Use `appointmentCalendars.list` to find its id first.",
      successStatus: 204,
      tags,
    })
    .input(appointmentCalendarIdPublicRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await appointmentCalendarService.deleteMany({
        workspaceId: context.workspace.id,
        ids: [input.id],
      })
    }),

  getAvailability: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/appointment-calendars/{id}/availability",
      summary: "Check appointment availability for calendar",
      description:
        "Returns bookable slots between startDate and endDate, accounting for existing appointments, buffers, and connected external calendars.",
      tags,
    })
    .input(getAppointmentCalendarAvailabilityPublicRequest)
    .output(appointmentCalendarAvailabilityPublicResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await appointmentService.checkAvailability({
          workspaceId: context.workspace.id,
          calendarId: input.id,
          contactId: input.contactId,
          startDate: input.startDate,
          endDate: input.endDate,
        }),
    ),
}
