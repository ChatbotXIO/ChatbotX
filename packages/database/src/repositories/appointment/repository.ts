import {
  and,
  asc,
  count,
  type DatabaseClient,
  db,
  desc,
  eq,
  gt,
  isNull,
  lte,
  sql,
} from "@chatbotx.io/database/client"
import {
  appointmentCalendarModel,
  appointmentModel,
  contactModel,
} from "@chatbotx.io/database/schema"
import { getPaginationWithDefaults } from "@chatbotx.io/database/utils"
import { createId } from "@chatbotx.io/utils"
import {
  contactNamesMatch,
  contactSearchWords,
} from "../../contact-search-expressions"

export type AppointmentListTab = "next" | "past"

export type AppointmentListInput = {
  workspaceId: string
  calendarId?: string
  search?: string | null
  tab?: AppointmentListTab
  page?: number
  perPage?: number
}

export type CreateAppointmentInput = {
  workspaceId: string
  calendarId: string
  contactId: string
  conversationId?: string | null
  contactInboxId?: string | null
  startAt: Date
  endAt: Date
  inviteeTimezone: string
  locationType: (typeof appointmentModel.$inferInsert)["locationType"]
  locationDetail?: string | null
  externalSyncStatus?: (typeof appointmentModel.$inferInsert)["externalSyncStatus"]
  externalEventIntegrationId?: string | null
  externalEventProviderCalendarId?: string | null
}

const appointmentWhere = (input: AppointmentListInput, now = new Date()) =>
  and(
    eq(appointmentModel.workspaceId, input.workspaceId),
    isNull(appointmentModel.deletedAt),
    input.calendarId
      ? eq(appointmentModel.calendarId, input.calendarId)
      : undefined,
    input.tab === "past"
      ? lte(appointmentModel.startAt, now)
      : gt(appointmentModel.startAt, now),
    input.search
      ? contactNamesMatch(
          contactModel.firstName,
          contactModel.lastName,
          contactModel.displayName,
          contactSearchWords(input.search),
        )
      : undefined,
  )

// The list joins match on workspace as well as id, so a calendar or contact
// from another workspace can never be joined into a workspace's list. They are
// functions, not module constants, so importing this repository builds no SQL
// (tests that mock `@chatbotx.io/database/client` import it transitively).
const appointmentCalendarJoin = () =>
  and(
    eq(appointmentCalendarModel.id, appointmentModel.calendarId),
    eq(appointmentCalendarModel.workspaceId, appointmentModel.workspaceId),
  )

const appointmentContactJoin = () =>
  and(
    eq(contactModel.id, appointmentModel.contactId),
    eq(contactModel.workspaceId, appointmentModel.workspaceId),
  )

type AppointmentListRow = typeof appointmentModel.$inferSelect & {
  calendarName: string
  contact: {
    id: string
    avatar: string | null
    firstName: string | null
    lastName: string | null
    fullName: string | null
  }
}

export const appointmentRepository = {
  async list(
    input: AppointmentListInput,
    tx: DatabaseClient = db,
  ): Promise<{
    data: AppointmentListRow[]
    pageCount: number
    total: number
  }> {
    const pagination = getPaginationWithDefaults(input)
    const where = appointmentWhere(input)
    const [rows, totalRows] = await Promise.all([
      tx
        .select({
          id: appointmentModel.id,
          createdAt: appointmentModel.createdAt,
          updatedAt: appointmentModel.updatedAt,
          workspaceId: appointmentModel.workspaceId,
          calendarId: appointmentModel.calendarId,
          contactId: appointmentModel.contactId,
          conversationId: appointmentModel.conversationId,
          contactInboxId: appointmentModel.contactInboxId,
          startAt: appointmentModel.startAt,
          endAt: appointmentModel.endAt,
          inviteeTimezone: appointmentModel.inviteeTimezone,
          status: appointmentModel.status,
          locationType: appointmentModel.locationType,
          locationDetail: appointmentModel.locationDetail,
          externalEventId: appointmentModel.externalEventId,
          externalEventIntegrationId:
            appointmentModel.externalEventIntegrationId,
          externalEventProviderCalendarId:
            appointmentModel.externalEventProviderCalendarId,
          externalSyncStatus: appointmentModel.externalSyncStatus,
          cancelledAt: appointmentModel.cancelledAt,
          deletedAt: appointmentModel.deletedAt,
          calendarName: appointmentCalendarModel.name,
          contact: {
            id: contactModel.id,
            avatar: contactModel.avatar,
            firstName: contactModel.firstName,
            lastName: contactModel.lastName,
            fullName: contactModel.fullName,
          },
        })
        .from(appointmentModel)
        .innerJoin(appointmentCalendarModel, appointmentCalendarJoin())
        .innerJoin(contactModel, appointmentContactJoin())
        .where(where)
        .orderBy(desc(appointmentModel.startAt))
        .limit(pagination.limit)
        .offset(pagination.offset),
      tx
        .select({ count: count() })
        .from(appointmentModel)
        .innerJoin(appointmentCalendarModel, appointmentCalendarJoin())
        .innerJoin(contactModel, appointmentContactJoin())
        .where(where),
    ])
    const total = Number(totalRows[0]?.count ?? 0)

    return {
      data: rows,
      total,
      pageCount: Math.ceil(total / pagination.limit),
    }
  },

  async findBy(
    input: { workspaceId: string; id: string; includeDeleted?: boolean },
    tx: DatabaseClient = db,
  ) {
    return await tx.query.appointmentModel.findFirst({
      where: {
        id: input.id,
        workspaceId: input.workspaceId,
        deletedAt: input.includeDeleted ? undefined : { isNull: true },
      },
      with: {
        calendar: true,
        contact: true,
        conversation: true,
        contactInbox: true,
      },
    })
  },

  async findLatestForContact(
    input: { workspaceId: string; contactId: string },
    tx: DatabaseClient = db,
  ) {
    return await tx.query.appointmentModel.findFirst({
      where: {
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        status: "scheduled",
        deletedAt: { isNull: true },
      },
      orderBy: { createdAt: "desc" },
      with: {
        calendar: true,
        contact: true,
        conversation: true,
        contactInbox: true,
      },
    })
  },

  async create(input: CreateAppointmentInput, tx: DatabaseClient = db) {
    const [row] = await tx
      .insert(appointmentModel)
      .values({
        id: createId(),
        workspaceId: input.workspaceId,
        calendarId: input.calendarId,
        contactId: input.contactId,
        conversationId: input.conversationId ?? null,
        contactInboxId: input.contactInboxId ?? null,
        startAt: input.startAt,
        endAt: input.endAt,
        inviteeTimezone: input.inviteeTimezone,
        locationType: input.locationType,
        locationDetail: input.locationDetail ?? null,
        externalSyncStatus: input.externalSyncStatus,
        externalEventIntegrationId: input.externalEventIntegrationId ?? null,
        externalEventProviderCalendarId:
          input.externalEventProviderCalendarId ?? null,
      })
      .returning()
    return row
  },

  async listFutureScheduledForContact(
    input: { workspaceId: string; calendarId: string; contactId: string },
    tx: DatabaseClient = db,
  ) {
    return await tx.query.appointmentModel.findMany({
      where: {
        workspaceId: input.workspaceId,
        calendarId: input.calendarId,
        contactId: input.contactId,
        status: "scheduled",
        startAt: { gt: new Date() },
        deletedAt: { isNull: true },
      },
      orderBy: { startAt: "asc" },
      with: {
        calendar: true,
      },
    })
  },

  /**
   * Whether the contact already holds a scheduled appointment at exactly
   * `startAt` on the calendar. Group calendars keep capacity after one
   * booking, so this is the only guard against the same contact booking the
   * same slot twice. Served by `Appointment_contactId_calendarId_status_idx`.
   */
  async existsScheduledForContactAt(
    input: {
      workspaceId: string
      calendarId: string
      contactId: string
      startAt: Date
    },
    tx: DatabaseClient = db,
  ) {
    const row = await tx.query.appointmentModel.findFirst({
      where: {
        workspaceId: input.workspaceId,
        calendarId: input.calendarId,
        contactId: input.contactId,
        status: "scheduled",
        startAt: { eq: input.startAt },
        deletedAt: { isNull: true },
      },
      columns: { id: true },
    })
    return Boolean(row)
  },

  async listFutureScheduledByCalendar(
    input: { workspaceId: string; calendarId: string; now?: Date },
    tx: DatabaseClient = db,
  ) {
    return await tx.query.appointmentModel.findMany({
      where: {
        workspaceId: input.workspaceId,
        calendarId: input.calendarId,
        status: "scheduled",
        startAt: { gt: input.now ?? new Date() },
        deletedAt: { isNull: true },
      },
      columns: {
        id: true,
        workspaceId: true,
        calendarId: true,
        startAt: true,
      },
      orderBy: { startAt: "asc" },
    })
  },

  async listByContact(
    input: { workspaceId: string; contactId: string; limit?: number },
    tx: DatabaseClient = db,
  ) {
    const now = new Date()
    return await tx
      .select({
        id: appointmentModel.id,
        workspaceId: appointmentModel.workspaceId,
        calendarId: appointmentModel.calendarId,
        contactId: appointmentModel.contactId,
        conversationId: appointmentModel.conversationId,
        startAt: appointmentModel.startAt,
        endAt: appointmentModel.endAt,
        inviteeTimezone: appointmentModel.inviteeTimezone,
        status: appointmentModel.status,
        calendarName: appointmentCalendarModel.name,
      })
      .from(appointmentModel)
      .innerJoin(
        appointmentCalendarModel,
        eq(appointmentCalendarModel.id, appointmentModel.calendarId),
      )
      .where(
        and(
          eq(appointmentModel.workspaceId, input.workspaceId),
          eq(appointmentModel.contactId, input.contactId),
          isNull(appointmentModel.deletedAt),
        ),
      )
      .orderBy(
        sql`case when ${appointmentModel.startAt} >= ${now} then 0 else 1 end`,
        asc(
          sql`case when ${appointmentModel.startAt} >= ${now} then ${appointmentModel.startAt} end`,
        ),
        desc(
          sql`case when ${appointmentModel.startAt} < ${now} then ${appointmentModel.startAt} end`,
        ),
      )
      .limit(input.limit ?? 20)
  },

  async update(
    input: {
      workspaceId: string
      id: string
      status?: (typeof appointmentModel.$inferInsert)["status"]
      externalEventId?: string | null
      externalSyncStatus?: (typeof appointmentModel.$inferInsert)["externalSyncStatus"]
      cancelledAt?: Date | null
      deletedAt?: Date | null
    },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(appointmentModel)
      .set({
        status: input.status,
        externalEventId: input.externalEventId,
        externalSyncStatus: input.externalSyncStatus,
        cancelledAt: input.cancelledAt,
        deletedAt: input.deletedAt,
      })
      .where(
        and(
          eq(appointmentModel.id, input.id),
          eq(appointmentModel.workspaceId, input.workspaceId),
          isNull(appointmentModel.deletedAt),
        ),
      )
      .returning()
    return row
  },

  async cancelScheduled(
    input: {
      workspaceId: string
      id: string
      cancelledAt: Date
      externalSyncStatus?: (typeof appointmentModel.$inferInsert)["externalSyncStatus"]
    },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(appointmentModel)
      .set({
        status: "cancelled",
        cancelledAt: input.cancelledAt,
        externalSyncStatus: input.externalSyncStatus,
      })
      .where(
        and(
          eq(appointmentModel.id, input.id),
          eq(appointmentModel.workspaceId, input.workspaceId),
          eq(appointmentModel.status, "scheduled"),
          gt(appointmentModel.startAt, new Date()),
          isNull(appointmentModel.deletedAt),
        ),
      )
      .returning()
    return row
  },

  async persistExternalDestinationIfScheduled(
    input: {
      workspaceId: string
      id: string
      integrationId: string
      providerCalendarId: string
    },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(appointmentModel)
      .set({
        externalEventIntegrationId: input.integrationId,
        externalEventProviderCalendarId: input.providerCalendarId,
      })
      .where(
        and(
          eq(appointmentModel.id, input.id),
          eq(appointmentModel.workspaceId, input.workspaceId),
          eq(appointmentModel.status, "scheduled"),
          isNull(appointmentModel.deletedAt),
        ),
      )
      .returning()
    return row
  },

  async markExternalCreateSucceededIfScheduled(
    input: { workspaceId: string; id: string; externalEventId: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(appointmentModel)
      .set({
        externalEventId: input.externalEventId,
        externalSyncStatus: "synced",
      })
      .where(
        and(
          eq(appointmentModel.id, input.id),
          eq(appointmentModel.workspaceId, input.workspaceId),
          eq(appointmentModel.status, "scheduled"),
          isNull(appointmentModel.deletedAt),
        ),
      )
      .returning()
    return row
  },

  async markExternalCreateFailedIfScheduled(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(appointmentModel)
      .set({ externalSyncStatus: "failed" })
      .where(
        and(
          eq(appointmentModel.id, input.id),
          eq(appointmentModel.workspaceId, input.workspaceId),
          eq(appointmentModel.status, "scheduled"),
          isNull(appointmentModel.deletedAt),
        ),
      )
      .returning()
    return row
  },

  async markExternalCancelSucceededIfCancelled(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(appointmentModel)
      .set({ externalSyncStatus: "synced" })
      .where(
        and(
          eq(appointmentModel.id, input.id),
          eq(appointmentModel.workspaceId, input.workspaceId),
          eq(appointmentModel.status, "cancelled"),
          isNull(appointmentModel.deletedAt),
        ),
      )
      .returning()
    return row
  },

  async markExternalCancelFailedIfCancelled(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(appointmentModel)
      .set({ externalSyncStatus: "failed" })
      .where(
        and(
          eq(appointmentModel.id, input.id),
          eq(appointmentModel.workspaceId, input.workspaceId),
          eq(appointmentModel.status, "cancelled"),
          isNull(appointmentModel.deletedAt),
        ),
      )
      .returning()
    return row
  },

  async softDelete(
    input: {
      workspaceId: string
      id: string
      deletedAt: Date
    },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(appointmentModel)
      .set({
        deletedAt: input.deletedAt,
      })
      .where(
        and(
          eq(appointmentModel.id, input.id),
          eq(appointmentModel.workspaceId, input.workspaceId),
          isNull(appointmentModel.deletedAt),
        ),
      )
      .returning()
    return row
  },
}
