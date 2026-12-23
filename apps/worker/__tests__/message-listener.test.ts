import { EVENT_BUS_MESSAGE_ID } from "@chatbotx.io/event-bus"
import { messageEventTypeSchema } from "@chatbotx.io/flow-config"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockRecordSendFailure,
  mockRecordDelivered,
  mockAddBulk,
  mockAdsAddBulk,
  mockAdsEnabled,
  mockLoggerWarn,
} = vi.hoisted(() => ({
  mockAdsAddBulk: vi.fn().mockResolvedValue([]),
  mockAdsEnabled: vi.fn().mockReturnValue(true),
  mockRecordSendFailure: vi.fn().mockResolvedValue(undefined),
  mockRecordDelivered: vi.fn().mockResolvedValue(true),
  mockAddBulk: vi.fn().mockResolvedValue([]),
  mockLoggerWarn: vi.fn(),
}))

const makeService = (methods: string[]) =>
  Object.fromEntries(methods.map((method) => [method, vi.fn()]))

vi.mock("@chatbotx.io/analytics", () => ({
  broadcastAnalyticsService: makeService([
    "onMessageSent",
    "onFailed",
    "onDelivered",
    "onSeen",
  ]),
  commentAutomationAnalyticsService: makeService(["onSeen"]),
  contactAnalyticsService: makeService(["handleBlocked"]),
  flowAnalyticsService: makeService([
    "onMessageSent",
    "onMessageFailed",
    "onMessageDelivered",
  ]),
  macTrackingService: makeService([
    "trackMessageOut",
    "trackMessageOutHourly",
    "trackMessageIn",
    "trackMessageInHourly",
  ]),
  sequenceAnalyticsService: makeService([
    "onMessageSent",
    "onFailed",
    "onDelivered",
    "onSeen",
  ]),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactActivityService: { recordDelivered: mockRecordDelivered },
  contactInboxService: {
    recordSendFailure: mockRecordSendFailure,
  },
  isAdsAttributionEnabled: mockAdsEnabled,
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: mockLoggerWarn,
    error: vi.fn(),
  },
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  contactInfoCaptureQueue: { addBulk: mockAddBulk },
  adsAttributionQueue: { addBulk: mockAdsAddBulk },
}))

const { messageListeners } = await import("../src/events/message/listener")

function listenerNames(eventType: keyof typeof messageEventTypeSchema.enum) {
  return (
    messageListeners[messageEventTypeSchema.enum[eventType]]?.map(
      (listener) => listener.name,
    ) ?? []
  )
}

function failedListener() {
  const listener = messageListeners[
    messageEventTypeSchema.enum["message:failed"]
  ]?.find((candidate) => candidate.name === "contact-inbox-send-failure")

  if (!listener?.handler) {
    throw new Error("contact-inbox-send-failure listener is missing")
  }

  return listener
}

function _contactRepliedListener() {
  const listener = messageListeners[
    messageEventTypeSchema.enum["message:received"]
  ]?.find((candidate) => candidate.name === "ads-conversion-contact-replied")

  if (!listener?.handler) {
    throw new Error("ads-conversion-contact-replied listener is missing")
  }

  return listener
}

describe("messageListeners", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAddBulk.mockResolvedValue([])
    mockAdsAddBulk.mockResolvedValue([])
    mockAdsEnabled.mockReturnValue(true)
    mockRecordSendFailure.mockResolvedValue(undefined)
  })

  test("registers active-hourly only for real message activity", () => {
    expect(listenerNames("message:sent")).toContain("active-hourly")
    expect(listenerNames("message:received")).toContain("active-hourly")

    expect(listenerNames("message:delivered")).not.toContain("active-hourly")
    expect(listenerNames("message:seen")).not.toContain("active-hourly")
    expect(listenerNames("message:failed")).not.toContain("active-hourly")
  })

  test("records contact inbox send failures from message:failed events", async () => {
    await failedListener().handler?.([
      {
        context: {
          workspaceId: "ws-1",
          contactId: "contact-1",
          conversationId: "conv-1",
          channel: "messenger",
          contactInboxId: "ci-1",
        },
        action: { messageId: "msg-1" },
        errorData: { message: "provider rejected message" },
        occurredAt: new Date("2026-07-09T00:00:00.000Z"),
      },
    ])

    expect(mockRecordSendFailure).toHaveBeenCalledWith({
      contactInboxId: "ci-1",
      contactId: "contact-1",
      workspaceId: "ws-1",
      error: "provider rejected message",
    })
  })

  test("skips failures that do not include contactInboxId", async () => {
    await failedListener().handler?.([
      {
        context: {
          workspaceId: "ws-1",
          contactId: "contact-1",
          conversationId: "conv-1",
          channel: "messenger",
        },
        action: { messageId: "msg-1" },
        errorData: { message: "provider rejected message" },
        occurredAt: new Date("2026-07-09T00:00:00.000Z"),
      },
    ])

    expect(mockRecordSendFailure).not.toHaveBeenCalled()
  })

  test("returns failed event ids when contact inbox update fails", async () => {
    mockRecordSendFailure.mockRejectedValueOnce(new Error("database down"))

    const result = await failedListener().handler?.([
      {
        [EVENT_BUS_MESSAGE_ID]: "stream-1-0",
        context: {
          workspaceId: "ws-1",
          contactId: "contact-1",
          conversationId: "conv-1",
          channel: "messenger",
          contactInboxId: "ci-1",
        },
        action: { messageId: "msg-1" },
        errorData: "provider rejected message",
        occurredAt: new Date("2026-07-09T00:00:00.000Z"),
      },
    ])

    expect(result).toEqual({ failedMessageIds: ["stream-1-0"] })
  })

  test("has no contact-replied listener: the occurrence is stored with the persisted inbound message", () => {
    expect(listenerNames("message:received")).not.toContain(
      "ads-conversion-contact-replied",
    )
  })

  describe("last-delivered listener", () => {
    const lastDeliveredListener = () => {
      const listener = messageListeners[
        messageEventTypeSchema.enum["message:delivered"]
      ]?.find((candidate) => candidate.name === "last-delivered")
      if (!listener?.handler) {
        throw new Error("last-delivered listener is missing")
      }
      return listener
    }

    const delivered = (overrides: Record<string, unknown> = {}) => ({
      context: {
        workspaceId: "ws-1",
        contactId: "contact-1",
        conversationId: "conv-1",
        channel: "whatsapp",
      },
      action: { messageId: "msg-1" },
      occurredAt: new Date("2026-07-09T00:10:00.000Z"),
      ...overrides,
    })

    beforeEach(() => {
      mockRecordDelivered.mockResolvedValue(true)
    })

    test("is registered on message:delivered only", () => {
      expect(listenerNames("message:delivered")).toContain("last-delivered")
      expect(listenerNames("message:sent")).not.toContain("last-delivered")
    })

    test("prefers the provider's delivery time over the processing time", async () => {
      await lastDeliveredListener().handler?.([
        delivered({
          providerOccurredAt: new Date("2026-07-09T00:05:00.000Z"),
        }),
      ])

      expect(mockRecordDelivered).toHaveBeenCalledWith({
        records: [
          {
            contactId: "contact-1",
            deliveredAt: new Date("2026-07-09T00:05:00.000Z"),
          },
        ],
        workspaceId: "ws-1",
      })
    })

    test("falls back to occurredAt, including when the bus delivers it as a string", async () => {
      await lastDeliveredListener().handler?.([
        delivered({ occurredAt: "2026-07-09T00:10:00.000Z" }),
      ])

      expect(
        mockRecordDelivered.mock.calls[0]?.[0].records[0].deliveredAt,
      ).toEqual(new Date("2026-07-09T00:10:00.000Z"))
    })

    test("clamps a provider clock that is ahead so the state cannot be pinned to the future", async () => {
      const before = Date.now()
      await lastDeliveredListener().handler?.([
        delivered({ providerOccurredAt: new Date("2999-01-01T00:00:00.000Z") }),
      ])

      const recorded =
        mockRecordDelivered.mock.calls[0]?.[0].records[0].deliveredAt.getTime()
      expect(recorded).toBeGreaterThanOrEqual(before)
      expect(recorded).toBeLessThanOrEqual(Date.now())
    })

    test("writes one fenced call per workspace", async () => {
      await lastDeliveredListener().handler?.([
        delivered(),
        delivered({
          context: {
            workspaceId: "ws-2",
            contactId: "contact-9",
            conversationId: "conv-9",
            channel: "whatsapp",
          },
        }),
        delivered({ occurredAt: new Date("2026-07-09T00:20:00.000Z") }),
      ])

      expect(mockRecordDelivered).toHaveBeenCalledTimes(2)
      const byWorkspace = Object.fromEntries(
        mockRecordDelivered.mock.calls.map(([arg]) => [
          arg.workspaceId,
          arg.records.length,
        ]),
      )
      expect(byWorkspace).toEqual({ "ws-1": 2, "ws-2": 1 })
    })

    test("logs a failed workspace group and still records the others", async () => {
      mockRecordDelivered
        .mockRejectedValueOnce(new Error("database down"))
        .mockResolvedValueOnce(true)

      const result = await lastDeliveredListener().handler?.([
        delivered({ [EVENT_BUS_MESSAGE_ID]: "stream-1-0" }),
        delivered({
          [EVENT_BUS_MESSAGE_ID]: "stream-2-0",
          context: {
            workspaceId: "ws-2",
            contactId: "contact-9",
            conversationId: "conv-9",
            channel: "whatsapp",
          },
        }),
      ])

      // The bus acks the whole batch regardless, so nothing is reported back.
      expect(result).toBeUndefined()
      expect(mockRecordDelivered).toHaveBeenCalledTimes(2)
    })
  })
  describe("contact-info-capture", () => {
    const capturePayload = (overrides: Record<string, unknown> = {}) => ({
      workspaceId: "ws-1",
      contactId: "contact-1",
      contactInboxId: "ci-1",
      channel: "messenger",
      inboxId: "inbox-1",
      occurredAt: new Date("2026-11-18T10:00:00.123Z"),
      origin: "inbound" as const,
      messageId: "msg-1",
      contactInfoCapture: {
        infoTypes: ["phone" as const, "email" as const],
        conversationId: "conv-1",
        conversationCreatedAt: "2026-11-18T09:00:00.000Z",
      },
      ...overrides,
    })

    const captureListener = () => {
      const listener = messageListeners[
        messageEventTypeSchema.enum["message:received"]
      ]?.find((candidate) => candidate.name === "contact-info-capture")
      if (!listener?.handler) {
        throw new Error("contact-info-capture listener is missing")
      }
      return listener
    }

    test("enqueues one deduplicated job per inbound payload that carries the field", async () => {
      await captureListener().handler?.([capturePayload()])

      expect(mockAddBulk).toHaveBeenCalledTimes(1)
      const [jobs] = mockAddBulk.mock.calls[0] as [
        { name: string; data: unknown; opts: { jobId: string } }[],
      ]
      expect(jobs).toHaveLength(1)
      expect(jobs[0]?.opts.jobId).toBe("contact-info-capture-msg-1-s0")
      expect(jobs[0]?.opts.jobId).not.toContain(":")
      expect(jobs[0]?.data).toEqual({
        type: "capture",
        data: {
          workspaceId: "ws-1",
          contactId: "contact-1",
          contactInboxId: "ci-1",
          inboxId: "inbox-1",
          conversationId: "conv-1",
          conversationCreatedAt: "2026-11-18T09:00:00.000Z",
          messageId: "msg-1",
          messageCreatedAt: "2026-11-18T10:00:00.123Z",
          infoTypes: ["phone", "email"],
        },
      })
    })

    test("an event without the conversation start (queued before the field) still enqueues", async () => {
      await captureListener().handler?.([
        capturePayload({
          contactInfoCapture: {
            infoTypes: ["phone" as const],
            conversationId: "conv-1",
          },
        }),
      ])

      const [jobs] = mockAddBulk.mock.calls[0] as [
        { data: { data: Record<string, unknown> } }[],
      ]
      expect(jobs).toHaveLength(1)
      expect(jobs[0]?.data.data.conversationCreatedAt).toBeUndefined()
    })

    test("accepts a date that crossed the Redis stream as a string", async () => {
      await captureListener().handler?.([
        capturePayload({ occurredAt: "2026-11-18T10:00:00.123Z" }),
      ])

      const [jobs] = mockAddBulk.mock.calls[0] as [
        { data: { data: { messageCreatedAt: string } } }[],
      ]
      expect(jobs[0]?.data.data.messageCreatedAt).toBe(
        "2026-11-18T10:00:00.123Z",
      )
    })

    test("makes no queue call when the batch has no field", async () => {
      await captureListener().handler?.([
        capturePayload({ contactInfoCapture: undefined }),
      ])

      expect(mockAddBulk).not.toHaveBeenCalled()
    })

    test("skips non-inbound payloads, a missing message id and an invalid date", async () => {
      await captureListener().handler?.([
        capturePayload({ origin: undefined, messageId: "echo" }),
        capturePayload({ messageId: undefined }),
        capturePayload({ messageId: "bad-date", occurredAt: "not a date" }),
      ])

      expect(mockAddBulk).not.toHaveBeenCalled()
    })

    test("only the qualifying payloads of a mixed batch are enqueued", async () => {
      await captureListener().handler?.([
        capturePayload({ messageId: "msg-a" }),
        capturePayload({ messageId: "msg-b", contactInfoCapture: undefined }),
        capturePayload({ messageId: "msg-c" }),
      ])

      const [jobs] = mockAddBulk.mock.calls[0] as [
        { opts: { jobId: string } }[],
      ]
      expect(jobs.map((job) => job.opts.jobId)).toEqual([
        "contact-info-capture-msg-a-s0",
        "contact-info-capture-msg-c-s0",
      ])
    })

    test("a queue failure is logged with the error, not thrown", async () => {
      const err = new Error("redis down")
      mockAddBulk.mockRejectedValueOnce(err)

      await expect(
        captureListener().handler?.([capturePayload()]),
      ).resolves.toBeUndefined()
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ err }),
        expect.any(String),
      )
    })

    test("a hanging queue does not hold the batch past the timeout and the timeout is logged", async () => {
      vi.useFakeTimers()
      try {
        mockAddBulk.mockReturnValueOnce(new Promise(() => undefined))
        const done = captureListener().handler?.([capturePayload()])
        await vi.advanceTimersByTimeAsync(2500)

        await expect(done).resolves.toBeUndefined()
        expect(mockLoggerWarn).toHaveBeenCalledWith(
          expect.objectContaining({ count: 1, err: expect.any(Error) }),
          expect.stringContaining("did not finish in time"),
        )
      } finally {
        vi.useRealTimers()
      }
    })

    test("a rejection that arrives after the timeout is still logged", async () => {
      vi.useFakeTimers()
      try {
        const err = new Error("late redis failure")
        let rejectLate: (reason: Error) => void = () => undefined
        mockAddBulk.mockReturnValueOnce(
          new Promise((_resolve, reject) => {
            rejectLate = reject
          }),
        )
        const done = captureListener().handler?.([capturePayload()])
        await vi.advanceTimersByTimeAsync(2500)
        await done
        rejectLate(err)
        await vi.advanceTimersByTimeAsync(0)

        expect(mockLoggerWarn).toHaveBeenCalledWith(
          expect.objectContaining({ err }),
          expect.stringContaining("enqueue failed"),
        )
      } finally {
        vi.useRealTimers()
      }
    })
  })
  describe("ads-attribution", () => {
    const adsPayload = (overrides: Record<string, unknown> = {}) => ({
      workspaceId: "ws-1",
      contactId: "contact-1",
      contactInboxId: "ci-1",
      channel: "messenger",
      inboxId: "inbox-1",
      occurredAt: new Date("2026-11-18T10:00:00.123Z"),
      origin: "inbound" as const,
      messageId: "msg-1",
      mayStartConversation: true,
      ...overrides,
    })

    const adsListener = () => {
      const listener = messageListeners[
        messageEventTypeSchema.enum["message:received"]
      ]?.find((candidate) => candidate.name === "ads-attribution")
      if (!listener?.handler) {
        throw new Error("ads-attribution listener is missing")
      }
      return listener
    }

    const enqueuedJobs = () =>
      (mockAdsAddBulk.mock.calls[0]?.[0] ?? []) as {
        data: unknown
        opts: { jobId: string }
      }[]

    test("enqueues one deduplicated job for a message that may start a conversation", async () => {
      await adsListener().handler?.([adsPayload()])

      expect(enqueuedJobs()).toHaveLength(1)
      expect(enqueuedJobs()[0]?.opts.jobId).toBe("msg-msg-1")
      expect(enqueuedJobs()[0]?.opts.jobId).not.toContain(":")
      expect(enqueuedJobs()[0]?.data).toEqual({
        type: "message",
        data: {
          workspaceId: "ws-1",
          contactInboxId: "ci-1",
          messageId: "msg-1",
          messageCreatedAt: "2026-11-18T10:00:00.123Z",
          conversationCandidate: true,
          phone: false,
        },
      })
    })

    test("a phone number alone is enough for a job", async () => {
      await adsListener().handler?.([
        adsPayload({ mayStartConversation: undefined, hasPhone: true }),
      ])

      expect(enqueuedJobs()[0]?.data).toMatchObject({
        data: { conversationCandidate: false, phone: true },
      })
    })

    test("a message inside an active conversation enqueues nothing", async () => {
      await adsListener().handler?.([
        adsPayload({ mayStartConversation: undefined }),
      ])

      expect(mockAdsAddBulk).not.toHaveBeenCalled()
    })

    test("skips a message that is not inbound or has no id", async () => {
      await adsListener().handler?.([
        adsPayload({ origin: undefined }),
        adsPayload({ messageId: undefined }),
      ])

      expect(mockAdsAddBulk).not.toHaveBeenCalled()
    })

    test("the kill switch off enqueues nothing", async () => {
      mockAdsEnabled.mockReturnValue(false)

      await adsListener().handler?.([adsPayload()])

      expect(mockAdsAddBulk).not.toHaveBeenCalled()
    })

    test("a queue failure is logged with the error, not thrown", async () => {
      const err = new Error("redis down")
      mockAdsAddBulk.mockRejectedValueOnce(err)

      await expect(
        adsListener().handler?.([adsPayload()]),
      ).resolves.toBeUndefined()
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ err }),
        "ads-attribution: enqueue failed",
      )
    })
  })
})
