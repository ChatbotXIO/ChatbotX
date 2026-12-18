import { formatInTimeZone } from "date-fns-tz"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  findBy: vi.fn(),
  create: vi.fn(),
  existsScheduledForContactAt: vi.fn().mockResolvedValue(false),
  contactFindByIdOrFail: vi.fn(),
  conversationFindByOrFail: vi.fn(),
  list: vi.fn(),
  listByContact: vi.fn(),
  listFutureScheduledForContact: vi.fn(),
  cancelScheduled: vi.fn(),
  softDelete: vi.fn(),
  markCancelledByAppointment: vi.fn(),
  contactInboxFindByIdForContact: vi.fn(),
  contactInboxFindByUncached: vi.fn(),
  defaultQueueRemove: vi.fn(),
  defaultQueueAdd: vi.fn(),
  chatQueueAdd: vi.fn(),
  integrationQueueAdd: vi.fn(),
  findCalendarByOrFail: vi.fn(),
  hasExternalBusyConflictForSlot: vi.fn(),
  prepareAvailabilityContext: vi.fn(),
  generateAvailableSlots: vi.fn(),
  resolveAvailableSlotsForListing: vi.fn(),
  txExecute: vi.fn(),
  syncExternalCalendarEventJobId: vi.fn(
    (appointmentId: string, operation: string) =>
      `sync-external-event-${appointmentId}-${operation}`,
  ),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: mocks.transaction,
  },
  sql: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  appointmentRepository: {
    findBy: (...args: unknown[]) => mocks.findBy(...args),
    create: (...args: unknown[]) => mocks.create(...args),
    existsScheduledForContactAt: (...args: unknown[]) =>
      mocks.existsScheduledForContactAt(...args),
    list: (...args: unknown[]) => mocks.list(...args),
    listByContact: (...args: unknown[]) => mocks.listByContact(...args),
    listFutureScheduledForContact: (...args: unknown[]) =>
      mocks.listFutureScheduledForContact(...args),
    cancelScheduled: (...args: unknown[]) => mocks.cancelScheduled(...args),
    softDelete: (...args: unknown[]) => mocks.softDelete(...args),
  },
  appointmentReminderDispatchRepository: {
    markCancelledByAppointment: (...args: unknown[]) =>
      mocks.markCancelledByAppointment(...args),
  },
  contactInboxRepository: {
    findByIdForContact: (...args: unknown[]) =>
      mocks.contactInboxFindByIdForContact(...args),
  },
}))

vi.mock("@chatbotx.io/encryption", () => ({
  buildAppointmentCancelPostback: (token: string) =>
    `appointment_cancel:${token}`,
  signAppointmentCancelToken: vi.fn(async () => "cancel-token"),
  signAppointmentScheduleToken: vi.fn(async () => "schedule-token"),
}))

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  ChatJobAction: {
    sendChatMessage: "sendChatMessage",
  },
  DefaultJobAction: {
    syncExternalCalendarEvent: "syncExternalCalendarEvent",
  },
  IntegrationJobAction: {
    sendFlow: "sendFlow",
  },
  PURGE_WORKSPACES_INTERVAL_MINUTES: 30,
  defaultQueue: {
    add: (...args: unknown[]) => mocks.defaultQueueAdd(...args),
    remove: (...args: unknown[]) => mocks.defaultQueueRemove(...args),
  },
  chatQueue: {
    add: (...args: unknown[]) => mocks.chatQueueAdd(...args),
  },
  integrationQueue: {
    add: (...args: unknown[]) => mocks.integrationQueueAdd(...args),
  },
  syncExternalCalendarEventJobId: (...args: [string, "create" | "cancel"]) =>
    mocks.syncExternalCalendarEventJobId(...args),
}))

vi.mock("../src/appointment-calendar", () => ({
  appointmentCalendarService: {
    findByOrFail: (...args: unknown[]) => mocks.findCalendarByOrFail(...args),
    prepareAvailabilityContext: (...args: unknown[]) =>
      mocks.prepareAvailabilityContext(...args),
    hasExternalBusyConflictForSlot: (...args: unknown[]) =>
      mocks.hasExternalBusyConflictForSlot(...args),
    generateAvailableSlots: (...args: unknown[]) =>
      mocks.generateAvailableSlots(...args),
    resolveAvailableSlotsForListing: (...args: unknown[]) =>
      mocks.resolveAvailableSlotsForListing(...args),
  },
  matchesAvailabilityFingerprint: vi.fn(() => true),
}))

vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: {
    findByUncached: (...args: unknown[]) =>
      mocks.contactInboxFindByUncached(...args),
  },
}))

vi.mock("../src/contact", () => ({
  contactService: {
    findByIdOrFail: (...args: unknown[]) =>
      mocks.contactFindByIdOrFail(...args),
  },
}))

vi.mock("../src/conversation", () => ({
  conversationService: {
    findByOrFail: (...args: unknown[]) =>
      mocks.conversationFindByOrFail(...args),
  },
}))

vi.mock("../src/platform/settings", () => ({
  resolveTenantSettings: vi.fn(async () => ({
    appUrl: "https://app.example.test",
  })),
}))

const { appointmentService } = await import("../src/appointment/service")

// Defaults survive `vi.clearAllMocks()` (implementations are only removed by
// `vi.resetAllMocks()`, which this file never calls) — set once so every
// `bookAppointment` path below stays scoped-and-found unless a test overrides
// it to exercise the not-found guard explicitly.
mocks.contactFindByIdOrFail.mockResolvedValue({ id: "contact-1" })
mocks.conversationFindByOrFail.mockResolvedValue({
  id: "conversation-1",
  contactId: "contact-1",
})

const futureAppointment = {
  id: "appointment-1",
  workspaceId: "workspace-1",
  calendarId: "calendar-1",
  contactId: "contact-1",
  conversationId: "conversation-1",
  startAt: new Date("2099-01-01T10:00:00.000Z"),
  endAt: new Date("2099-01-01T10:30:00.000Z"),
  inviteeTimezone: "UTC",
  status: "scheduled",
  locationType: "onlineMeeting",
  locationDetail: null,
  externalSyncStatus: null,
  cancelledAt: null,
  deletedAt: null,
  calendar: {
    id: "calendar-1",
    name: "Demo Calendar",
    externalConnectionId: "integration-1",
    confirmationFlowId: "confirmation-flow-1",
    cancellationFlowId: "flow-1",
    confirmationMessage: null,
  },
  contact: {
    firstName: "Ada",
    lastName: "Lovelace",
    fullName: "Ada Lovelace",
    email: null,
    phoneNumber: null,
  },
}

const createdAppointment = {
  id: "appointment-1",
  workspaceId: "workspace-1",
  calendarId: "calendar-1",
  contactId: "contact-1",
  conversationId: "conversation-1",
  startAt: new Date("2099-01-01T10:00:00.000Z"),
  endAt: new Date("2099-01-01T10:30:00.000Z"),
  inviteeTimezone: "UTC",
  status: "scheduled",
  locationType: "onlineMeeting",
  locationDetail: null,
  externalSyncStatus: null,
  cancelledAt: null,
  deletedAt: null,
}

const conversation = {
  id: "conversation-1",
  workspaceId: "workspace-1",
  contactId: "contact-1",
}

const contactInbox = {
  id: "contact-inbox-1",
  workspaceId: "workspace-1",
  contactId: "contact-1",
  channel: "messenger",
  sourceId: "psid-1",
}

const fullAppointment = {
  ...futureAppointment,
  conversation,
}

describe("appointmentService.listContactAppointments", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listByContact.mockResolvedValue([
      {
        id: "appointment-1",
        workspaceId: "workspace-1",
        contactId: "contact-1",
        calendarName: "Demo Calendar",
        startAt: new Date("2099-01-01T10:00:00.000Z"),
      },
    ])
  })

  test("lists appointments for one workspace contact through the repository", async () => {
    await expect(
      appointmentService.listContactAppointments({
        workspaceId: "workspace-1",
        contactId: "contact-1",
      }),
    ).resolves.toHaveLength(1)

    expect(mocks.listByContact).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      contactId: "contact-1",
    })
  })
})

describe("appointmentService.list", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.list.mockResolvedValue({
      data: [
        {
          ...createdAppointment,
          calendarName: "Demo Calendar",
          contact: {
            id: "contact-1",
            avatar: null,
            firstName: "Ada",
            lastName: "Lovelace",
            fullName: "Ada Lovelace",
          },
        },
      ],
      total: 1,
      pageCount: 1,
    })
  })

  test("lists appointments and signs schedule detail URLs", async () => {
    await expect(
      appointmentService.list({
        workspaceId: "workspace-1",
        tab: "next",
        search: "Ada",
        page: 2,
        perPage: 5,
        appUrl: "https://app.example.test",
      }),
    ).resolves.toMatchObject({
      data: [
        {
          id: "appointment-1",
          contactName: "Ada Lovelace",
          scheduleUrl:
            "https://app.example.test/booking/schedule?token=schedule-token",
          cancellable: true,
          deletable: false,
        },
      ],
      total: 1,
      pageCount: 1,
    })

    expect(mocks.list).toHaveBeenCalledWith(
      {
        workspaceId: "workspace-1",
        calendarId: undefined,
        tab: "next",
        search: "Ada",
        page: 2,
        perPage: 5,
      },
      undefined,
    )
  })
})

describe("appointmentService.cancelAppointmentByToken", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) => await fn("tx"),
    )
    mocks.findBy.mockResolvedValue(futureAppointment)
    mocks.cancelScheduled.mockResolvedValue({
      ...futureAppointment,
      status: "cancelled",
      cancelledAt: new Date("2099-01-01T09:00:00.000Z"),
    })
    mocks.markCancelledByAppointment.mockResolvedValue([])
    mocks.defaultQueueRemove.mockResolvedValue(0)
  })

  test("cancels once and enqueues external sync for the winning request", async () => {
    await expect(
      appointmentService.cancelAppointmentByToken({
        workspaceId: "workspace-1",
        appointmentId: "appointment-1",
        contactId: "contact-1",
      }),
    ).resolves.toMatchObject({ cancellable: true })

    expect(mocks.cancelScheduled).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        id: "appointment-1",
        externalSyncStatus: "pending",
      }),
      "tx",
    )
    expect(mocks.markCancelledByAppointment).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      appointmentId: "appointment-1",
    })
    expect(mocks.defaultQueueAdd).toHaveBeenCalledWith(
      "syncExternalCalendarEvent",
      {
        type: "syncExternalCalendarEvent",
        data: {
          workspaceId: "workspace-1",
          appointmentId: "appointment-1",
          operation: "cancel",
        },
      },
      { jobId: "sync-external-event-appointment-1-cancel" },
    )
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("does not run side effects when the conditional cancel loses the race", async () => {
    mocks.cancelScheduled.mockResolvedValue(undefined)

    await expect(
      appointmentService.cancelAppointmentByToken({
        workspaceId: "workspace-1",
        appointmentId: "appointment-1",
        contactId: "contact-1",
      }),
    ).resolves.toMatchObject({ cancellable: false })

    expect(mocks.defaultQueueAdd).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("rejects a token payload for a different contact", async () => {
    await expect(
      appointmentService.cancelAppointmentByToken({
        workspaceId: "workspace-1",
        appointmentId: "appointment-1",
        contactId: "contact-2",
      }),
    ).rejects.toThrow("Appointment not found")

    expect(mocks.cancelScheduled).not.toHaveBeenCalled()
  })
})

describe("appointmentService.cancelAppointment", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) => await fn("tx"),
    )
    mocks.listFutureScheduledForContact.mockResolvedValue([futureAppointment])
    mocks.cancelScheduled.mockResolvedValue({
      ...futureAppointment,
      status: "cancelled",
      cancelledAt: new Date("2099-01-01T09:00:00.000Z"),
    })
    mocks.markCancelledByAppointment.mockResolvedValue([])
    mocks.defaultQueueRemove.mockResolvedValue(0)
  })

  test("enqueues the cancellation flow with the cancelled appointmentId", async () => {
    await expect(
      appointmentService.cancelAppointment({
        workspaceId: "workspace-1",
        calendarId: "calendar-1",
        contactId: "contact-1",
        conversationId: "conversation-1",
        contactInboxId: "contact-inbox-1",
      }),
    ).resolves.toMatchObject({ id: "appointment-1", status: "cancelled" })

    expect(mocks.integrationQueueAdd).toHaveBeenCalledWith("sendFlow", {
      type: "sendFlow",
      data: {
        conversationId: "conversation-1",
        contactInboxId: "contact-inbox-1",
        flowId: "flow-1",
        metadata: undefined,
        appointmentId: "appointment-1",
        origin: "channel",
      },
    })
  })
})

describe("appointmentService.cancelAppointmentById", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) => await fn("tx"),
    )
    mocks.findBy.mockResolvedValue(futureAppointment)
    mocks.cancelScheduled.mockResolvedValue({
      ...futureAppointment,
      status: "cancelled",
      cancelledAt: new Date("2099-01-01T09:00:00.000Z"),
    })
    mocks.markCancelledByAppointment.mockResolvedValue([])
    mocks.defaultQueueRemove.mockResolvedValue(0)
  })

  test("cancels an upcoming scheduled appointment through the shared side effects", async () => {
    await expect(
      appointmentService.cancelAppointmentById({
        workspaceId: "workspace-1",
        appointmentId: "appointment-1",
      }),
    ).resolves.toMatchObject({ id: "appointment-1", status: "cancelled" })

    expect(mocks.cancelScheduled).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        id: "appointment-1",
        externalSyncStatus: "pending",
      }),
      "tx",
    )
    expect(mocks.markCancelledByAppointment).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      appointmentId: "appointment-1",
    })
    expect(mocks.defaultQueueAdd).toHaveBeenCalledWith(
      "syncExternalCalendarEvent",
      expect.objectContaining({
        data: {
          workspaceId: "workspace-1",
          appointmentId: "appointment-1",
          operation: "cancel",
        },
      }),
      { jobId: "sync-external-event-appointment-1-cancel" },
    )
  })
})

describe("appointmentService.deleteAppointmentById", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) => await fn("tx"),
    )
    mocks.softDelete.mockResolvedValue({
      ...createdAppointment,
      deletedAt: new Date("2099-01-01T09:00:00.000Z"),
    })
  })

  test("blocks deleting upcoming scheduled appointments", async () => {
    mocks.findBy.mockResolvedValue(futureAppointment)

    await expect(
      appointmentService.deleteAppointmentById({
        workspaceId: "workspace-1",
        appointmentId: "appointment-1",
      }),
    ).rejects.toThrow("Cancel upcoming appointments before deleting them")

    expect(mocks.softDelete).not.toHaveBeenCalled()
  })

  test("soft-deletes appointments that are not upcoming scheduled", async () => {
    mocks.findBy.mockResolvedValue({
      ...futureAppointment,
      status: "cancelled",
    })

    await expect(
      appointmentService.deleteAppointmentById({
        workspaceId: "workspace-1",
        appointmentId: "appointment-1",
      }),
    ).resolves.toMatchObject({ id: "appointment-1" })

    expect(mocks.softDelete).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        id: "appointment-1",
        deletedAt: expect.any(Date),
      }),
      "tx",
    )
    expect(mocks.defaultQueueAdd).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })
})

describe("appointmentService.checkAvailability", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findCalendarByOrFail.mockResolvedValue({
      id: "calendar-1",
      name: "Demo Calendar",
      timezone: "UTC",
    })
  })

  test("caps the formatted text to the 30 slots nearest to startDate", async () => {
    const slots = Array.from({ length: 45 }, (_, index) => {
      const startAt = new Date(
        Date.UTC(2099, 0, 1, 9, 0, 0) + index * 30 * 60 * 1000,
      )
      return { startAt, endAt: new Date(startAt.getTime() + 30 * 60 * 1000) }
    })
    mocks.resolveAvailableSlotsForListing.mockResolvedValue(slots)

    const result = await appointmentService.checkAvailability({
      workspaceId: "workspace-1",
      calendarId: "calendar-1",
      startDate: new Date("2099-01-01T00:00:00.000Z"),
      endDate: new Date("2099-01-05T00:00:00.000Z"),
    })

    expect(result.slots).toHaveLength(45)
    expect(result.text.match(/2099/g)).toHaveLength(30)
    expect(result.text).not.toContain("Available slots")
    expect(result.text).not.toContain(
      formatInTimeZone(
        // biome-ignore lint/style/noNonNullAssertion: test fixture always has a last slot
        slots.at(-1)!.startAt,
        "UTC",
        "yyyy-MM-dd hh:mm:ss a",
      ),
    )
  })

  test("formats slots without a text prefix", async () => {
    const startAt = new Date(Date.UTC(2026, 7, 26, 3, 10, 0))
    mocks.resolveAvailableSlotsForListing.mockResolvedValue([
      { startAt, endAt: new Date(startAt.getTime() + 5 * 60 * 1000) },
    ])

    const result = await appointmentService.checkAvailability({
      workspaceId: "workspace-1",
      calendarId: "calendar-1",
      startDate: new Date("2026-08-26T00:00:00.000Z"),
      endDate: new Date("2026-08-26T23:59:59.000Z"),
    })

    expect(result.text).toBe("2026-08-26 03:10:00 AM")
  })
})

describe("appointmentService.completeWebviewBooking", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const tx = { execute: mocks.txExecute }
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) => await fn(tx),
    )
    mocks.findCalendarByOrFail.mockResolvedValue({
      id: "calendar-1",
      name: "Demo Calendar",
      active: true,
      timezone: "UTC",
      updatedAt: new Date("2099-01-01T00:00:00.000Z"),
      durationMinutes: 30,
      locationType: "onlineMeeting",
      locationDetail: null,
      externalConnectionId: null,
      confirmationFlowId: "confirmation-flow-1",
      maxAppointmentsPerUser: 1,
    })
    mocks.prepareAvailabilityContext.mockResolvedValue({
      calendarFingerprint: {
        externalConnectionId: null,
        timezone: "UTC",
        updatedAt: new Date("2099-01-01T00:00:00.000Z").getTime(),
      },
      externalBusyIntervals: [],
      listingEmpty: false,
    })
    mocks.hasExternalBusyConflictForSlot.mockResolvedValue(false)
    mocks.generateAvailableSlots.mockResolvedValue([
      {
        startAt: new Date("2099-01-01T10:00:00.000Z"),
        endAt: new Date("2099-01-01T10:30:00.000Z"),
      },
    ])
    mocks.listFutureScheduledForContact.mockResolvedValue([])
    mocks.create.mockResolvedValue(createdAppointment)
    mocks.findBy.mockResolvedValue(fullAppointment)
    mocks.contactInboxFindByIdForContact.mockResolvedValue(contactInbox)
    mocks.contactInboxFindByUncached.mockResolvedValue(contactInbox)
    mocks.defaultQueueAdd.mockResolvedValue(undefined)
    mocks.chatQueueAdd.mockResolvedValue(undefined)
    mocks.integrationQueueAdd.mockResolvedValue(undefined)
  })

  test("books the slot and enqueues the configured confirmation flow, without a duplicate chat confirmation", async () => {
    await expect(
      appointmentService.completeWebviewBooking({
        tokenPayload: {
          workspaceId: "workspace-1",
          calendarId: "calendar-1",
          contactId: "contact-1",
          conversationId: "conversation-1",
          contactInboxId: "contact-inbox-1",
          channel: "messenger",
          flowId: "flow-1",
          flowVersionId: "flow-version-1",
          stepId: "step-1",
          expiresAt: Date.now() + 60_000,
        },
        selectedStartAt: new Date("2099-01-01T10:00:00.000Z"),
        inviteeTimezone: "UTC",
        appUrl: "https://app.example.test",
      }),
    ).resolves.toMatchObject({
      scheduleUrl: expect.stringContaining("/booking/schedule?token="),
      cancelUrl: expect.stringContaining("/booking/cancel?token="),
    })

    expect(mocks.chatQueueAdd).not.toHaveBeenCalled()
    expect(mocks.txExecute).toHaveBeenCalledTimes(2)
    expect(mocks.hasExternalBusyConflictForSlot).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      calendarId: "calendar-1",
      externalConnectionId: null,
      startAt: new Date("2099-01-01T10:00:00.000Z"),
      endAt: new Date("2099-01-01T10:30:00.000Z"),
    })
    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(1)
    expect(mocks.integrationQueueAdd).toHaveBeenCalledWith("sendFlow", {
      type: "sendFlow",
      data: expect.objectContaining({
        conversationId: "conversation-1",
        contactInboxId: "contact-inbox-1",
        flowId: "confirmation-flow-1",
        appointmentId: "appointment-1",
      }),
    })
    expect(
      mocks.integrationQueueAdd.mock.calls[0]?.[1].data,
    ).not.toHaveProperty("flowVersionId", "flow-version-1")
  })

  test("rejects booking when the contact already has a scheduled appointment for the calendar", async () => {
    mocks.listFutureScheduledForContact.mockResolvedValueOnce([
      futureAppointment,
    ])

    await expect(
      appointmentService.completeWebviewBooking({
        tokenPayload: {
          workspaceId: "workspace-1",
          calendarId: "calendar-1",
          contactId: "contact-1",
          conversationId: "conversation-1",
          contactInboxId: "contact-inbox-1",
          channel: "messenger",
          flowId: "flow-1",
          flowVersionId: "flow-version-1",
          stepId: "step-1",
          expiresAt: Date.now() + 60_000,
        },
        selectedStartAt: new Date("2099-01-01T10:00:00.000Z"),
        inviteeTimezone: "UTC",
        appUrl: "https://app.example.test",
      }),
    ).rejects.toMatchObject({ code: "appointmentAlreadyScheduled" })

    expect(mocks.listFutureScheduledForContact).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        calendarId: "calendar-1",
        contactId: "contact-1",
        conversationId: "conversation-1",
        contactInboxId: "contact-inbox-1",
        startAt: new Date("2099-01-01T10:00:00.000Z"),
      }),
      expect.objectContaining({ execute: mocks.txExecute }),
    )
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.chatQueueAdd).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("books past the default cap when maxAppointmentsPerUser is null (unlimited)", async () => {
    mocks.findCalendarByOrFail.mockResolvedValue({
      id: "calendar-1",
      name: "Demo Calendar",
      active: true,
      timezone: "UTC",
      updatedAt: new Date("2099-01-01T00:00:00.000Z"),
      durationMinutes: 30,
      locationType: "onlineMeeting",
      locationDetail: null,
      externalConnectionId: null,
      confirmationFlowId: "confirmation-flow-1",
      maxAppointmentsPerUser: null,
    })
    mocks.listFutureScheduledForContact.mockResolvedValueOnce([
      futureAppointment,
    ])

    await expect(
      appointmentService.completeWebviewBooking({
        tokenPayload: {
          workspaceId: "workspace-1",
          calendarId: "calendar-1",
          contactId: "contact-1",
          conversationId: "conversation-1",
          contactInboxId: "contact-inbox-1",
          channel: "messenger",
          flowId: "flow-1",
          flowVersionId: "flow-version-1",
          stepId: "step-1",
          expiresAt: Date.now() + 60_000,
        },
        selectedStartAt: new Date("2099-01-01T10:00:00.000Z"),
        inviteeTimezone: "UTC",
        appUrl: "https://app.example.test",
      }),
    ).resolves.toMatchObject({
      scheduleUrl: expect.stringContaining("/booking/schedule?token="),
    })

    expect(mocks.create).toHaveBeenCalled()
  })

  test("throws slot unavailable when external slot revalidation conflicts", async () => {
    mocks.findCalendarByOrFail.mockResolvedValue({
      id: "calendar-1",
      name: "Demo Calendar",
      active: true,
      timezone: "UTC",
      updatedAt: new Date("2099-01-01T00:00:00.000Z"),
      durationMinutes: 30,
      locationType: "onlineMeeting",
      locationDetail: null,
      externalConnectionId: "integration-1",
      confirmationFlowId: "confirmation-flow-1",
    })
    mocks.hasExternalBusyConflictForSlot.mockResolvedValue(true)

    await expect(
      appointmentService.bookAppointment({
        workspaceId: "workspace-1",
        calendarId: "calendar-1",
        contactId: "contact-1",
        conversationId: "conversation-1",
        contactInboxId: "contact-inbox-1",
        startAt: new Date("2099-01-01T10:00:00.000Z"),
        inviteeTimezone: "UTC",
      }),
    ).rejects.toMatchObject({ code: "slotUnavailable" })

    expect(mocks.generateAvailableSlots).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("rejects a foreign-workspace contactId before touching availability or the transaction", async () => {
    mocks.contactFindByIdOrFail.mockRejectedValueOnce(
      new Error("Contact not found"),
    )

    await expect(
      appointmentService.bookAppointment({
        workspaceId: "workspace-1",
        calendarId: "calendar-1",
        contactId: "contact-from-workspace-2",
        startAt: new Date("2099-01-01T10:00:00.000Z"),
        inviteeTimezone: "UTC",
      }),
    ).rejects.toThrow("Contact not found")

    expect(mocks.contactFindByIdOrFail).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "contact-from-workspace-2",
    })
    expect(mocks.prepareAvailabilityContext).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("rejects a foreign-workspace conversationId before touching availability or the transaction", async () => {
    mocks.conversationFindByOrFail.mockRejectedValueOnce(
      new Error("Conversation not found"),
    )

    await expect(
      appointmentService.bookAppointment({
        workspaceId: "workspace-1",
        calendarId: "calendar-1",
        contactId: "contact-1",
        conversationId: "conversation-from-workspace-2",
        startAt: new Date("2099-01-01T10:00:00.000Z"),
        inviteeTimezone: "UTC",
      }),
    ).rejects.toThrow("Conversation not found")

    expect(mocks.conversationFindByOrFail).toHaveBeenCalledWith({
      where: {
        workspaceId: "workspace-1",
        id: "conversation-from-workspace-2",
      },
    })
    expect(mocks.prepareAvailabilityContext).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("throws slot unavailable when a webview booking is outside the token range", async () => {
    await expect(
      appointmentService.completeWebviewBooking({
        tokenPayload: {
          workspaceId: "workspace-1",
          calendarId: "calendar-1",
          contactId: "contact-1",
          conversationId: "conversation-1",
          contactInboxId: "contact-inbox-1",
          channel: "messenger",
          flowId: "flow-1",
          flowVersionId: "flow-version-1",
          stepId: "step-1",
          availabilityStartAt: "2099-01-01T00:00:00.000Z",
          availabilityEndAt: "2099-01-01T09:59:59.999Z",
          expiresAt: Date.now() + 60_000,
        },
        selectedStartAt: new Date("2099-01-01T10:00:00.000Z"),
        inviteeTimezone: "UTC",
        appUrl: "https://app.example.test",
      }),
    ).rejects.toMatchObject({ code: "slotUnavailable" })

    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.chatQueueAdd).not.toHaveBeenCalled()
  })

  describe("bookAppointment", () => {
    const bookInput = {
      workspaceId: "workspace-1",
      calendarId: "calendar-1",
      contactId: "contact-1",
      startAt: new Date("2099-01-01T10:00:00.000Z"),
      inviteeTimezone: "UTC",
    }
    const groupCalendar = {
      id: "calendar-1",
      name: "Group Calendar",
      active: true,
      timezone: "UTC",
      updatedAt: new Date("2099-01-01T00:00:00.000Z"),
      durationMinutes: 30,
      locationType: "onlineMeeting",
      locationDetail: null,
      externalConnectionId: null,
      confirmationFlowId: "confirmation-flow-1",
      allowGroupMeeting: true,
      maxPerSlot: 5,
      maxAppointmentsPerUser: null,
    }

    beforeEach(() => {
      // An earlier test queues a `listFutureScheduledForContact` result it
      // never consumes (unlimited cap skips the lookup); drop it here.
      mocks.listFutureScheduledForContact.mockReset()
      mocks.listFutureScheduledForContact.mockResolvedValue([])
      mocks.existsScheduledForContactAt.mockReset()
      mocks.existsScheduledForContactAt.mockResolvedValue(false)
    })

    test("rejects a conversation of another contact before booking", async () => {
      mocks.conversationFindByOrFail.mockResolvedValueOnce({
        id: "conversation-2",
        contactId: "contact-2",
      })

      await expect(
        appointmentService.bookAppointment({
          ...bookInput,
          conversationId: "conversation-2",
        }),
      ).rejects.toMatchObject({
        code: "invalidAppointmentConversation",
        httpStatusCode: 400,
      })
      expect(mocks.transaction).not.toHaveBeenCalled()
      expect(mocks.create).not.toHaveBeenCalled()
    })

    test("rejects a conversation of another contact even with a contact inbox", async () => {
      mocks.conversationFindByOrFail.mockResolvedValueOnce({
        id: "conversation-2",
        contactId: "contact-2",
      })

      await expect(
        appointmentService.bookAppointment({
          ...bookInput,
          conversationId: "conversation-2",
          contactInboxId: "contact-inbox-1",
        }),
      ).rejects.toMatchObject({ code: "invalidAppointmentConversation" })
      expect(mocks.transaction).not.toHaveBeenCalled()
    })

    test("sends the confirmation flow when booked on a conversation and contact inbox", async () => {
      await appointmentService.bookAppointment({
        ...bookInput,
        conversationId: "conversation-1",
        contactInboxId: "contact-inbox-1",
      })

      expect(mocks.integrationQueueAdd).toHaveBeenCalledWith("sendFlow", {
        type: "sendFlow",
        data: expect.objectContaining({
          conversationId: "conversation-1",
          contactInboxId: "contact-inbox-1",
          flowId: "confirmation-flow-1",
        }),
      })
    })

    test("falls back to the calendar timezone for an unrecognised invitee timezone", async () => {
      mocks.findCalendarByOrFail.mockResolvedValue({
        ...groupCalendar,
        timezone: "Asia/Ho_Chi_Minh",
      })

      await appointmentService.bookAppointment({
        ...bookInput,
        inviteeTimezone: "GMT+7",
      })

      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ inviteeTimezone: "Asia/Ho_Chi_Minh" }),
        expect.anything(),
      )
    })

    test("keeps a valid IANA invitee timezone", async () => {
      mocks.findCalendarByOrFail.mockResolvedValue({
        ...groupCalendar,
        timezone: "Asia/Ho_Chi_Minh",
      })

      await appointmentService.bookAppointment({
        ...bookInput,
        inviteeTimezone: "Europe/Paris",
      })

      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ inviteeTimezone: "Europe/Paris" }),
        expect.anything(),
      )
    })

    test("books silently without a contact inbox", async () => {
      await appointmentService.bookAppointment({
        ...bookInput,
        conversationId: "conversation-1",
      })

      expect(mocks.create).toHaveBeenCalled()
      expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
    })

    test("rejects the same contact booking the same start twice on a group calendar", async () => {
      mocks.findCalendarByOrFail.mockResolvedValue(groupCalendar)
      mocks.existsScheduledForContactAt.mockResolvedValueOnce(true)

      await expect(
        appointmentService.bookAppointment(bookInput),
      ).rejects.toMatchObject({ code: "appointmentAlreadyScheduled" })
      expect(mocks.existsScheduledForContactAt).toHaveBeenCalledWith(
        {
          workspaceId: "workspace-1",
          calendarId: "calendar-1",
          contactId: "contact-1",
          startAt: new Date("2099-01-01T10:00:00.000Z"),
        },
        expect.objectContaining({ execute: mocks.txExecute }),
      )
      expect(mocks.create).not.toHaveBeenCalled()
    })

    test("lets the contact book another start, and others the same start, on a group calendar", async () => {
      mocks.findCalendarByOrFail.mockResolvedValue(groupCalendar)
      mocks.existsScheduledForContactAt.mockResolvedValue(false)

      await appointmentService.bookAppointment({
        ...bookInput,
        contactId: "contact-2",
      })
      expect(mocks.existsScheduledForContactAt).toHaveBeenLastCalledWith(
        expect.objectContaining({ contactId: "contact-2" }),
        expect.anything(),
      )
      expect(mocks.create).toHaveBeenCalledTimes(1)
    })
  })
})
