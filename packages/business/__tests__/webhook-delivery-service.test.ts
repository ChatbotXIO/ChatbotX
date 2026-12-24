// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listDueWebhookDeliveries: vi.fn(),
  claimWebhookDelivery: vi.fn(),
  expireStaleWebhookDeliveries: vi.fn(),
  getWebhookDelivery: vi.fn(),
  insertWebhookDeliveryResend: vi.fn(),
  listNames: vi.fn(),
  listWebhookDeliveries: vi.fn(),
  recordWebhookDeliveries: vi.fn(),
  settleWebhookDelivery: vi.fn(),
  cacheGet: vi.fn(),
  enqueueWebhookDeliveries: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: { id: "main-db" } }))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueWebhookDeliveries: mocks.enqueueWebhookDeliveries,
}))
vi.mock("../src/logger", () => ({ logger: { warn: mocks.warn } }))
vi.mock("@chatbotx.io/events", () => ({
  MessageSubscriptionCache: class {},
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  listWebhookMessageSubscriptions: vi.fn(),
  listDueWebhookDeliveries: mocks.listDueWebhookDeliveries,
  claimWebhookDelivery: mocks.claimWebhookDelivery,
  expireStaleWebhookDeliveries: mocks.expireStaleWebhookDeliveries,
  getWebhookDelivery: mocks.getWebhookDelivery,
  insertWebhookDeliveryResend: mocks.insertWebhookDeliveryResend,
  listWebhookDeliveries: mocks.listWebhookDeliveries,
  recordWebhookDeliveries: mocks.recordWebhookDeliveries,
  settleWebhookDelivery: mocks.settleWebhookDelivery,
  userRepository: { listNames: mocks.listNames },
}))
vi.mock("../src/webhook/message-subscriptions", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/webhook/message-subscriptions")
  >()),
  messageSubscriptionCache: { get: mocks.cacheGet },
}))

const { webhookDeliveryService } = await import(
  "../src/webhook/delivery-service"
)

const NOW = new Date("2026-12-23T12:00:00.000Z")
const WS = "ws-1"

const allInboxes = (webhookId: string) => ({
  webhookId,
  inboxScope: "all" as const,
  inboxIds: new Set<string>(),
})

const base = {
  workspaceId: WS,
  conversationId: "conv-1",
  contactId: "contact-1",
  inboxId: "inbox-1",
  channelType: "messenger",
  occurredAt: NOW,
  message: {
    id: "msg-1",
    text: "hi",
    contentType: "text" as const,
    contentAttributes: null,
    attachments: [],
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.recordWebhookDeliveries.mockImplementation(
    async (input: { webhookIds: string[] }) =>
      input.webhookIds.map((webhookId) => ({
        id: `delivery-${webhookId}`,
        createdAt: NOW,
        webhookId,
      })),
  )
})

describe("recordMessageEvent", () => {
  test("with no subscriber it records nothing and does no database write", async () => {
    mocks.cacheGet.mockResolvedValue({})

    const result = await webhookDeliveryService.recordMessageEvent({
      ...base,
      event: "received",
    })

    expect(result).toEqual([])
    expect(mocks.recordWebhookDeliveries).not.toHaveBeenCalled()
  })

  test("records one payload for every matching webhook and returns what to enqueue", async () => {
    mocks.cacheGet.mockResolvedValue({
      received: [allInboxes("w1"), allInboxes("w2")],
    })

    const result = await webhookDeliveryService.recordMessageEvent({
      ...base,
      event: "received",
    })

    expect(mocks.recordWebhookDeliveries).toHaveBeenCalledTimes(1)
    const [input] = mocks.recordWebhookDeliveries.mock.calls[0]
    expect(input).toMatchObject({
      eventId: "message_received-msg-1",
      eventType: "message_received",
      webhookIds: ["w1", "w2"],
      workspaceId: WS,
    })
    expect(input.payload).toMatchObject({
      event: "message_received",
      event_id: "message_received-msg-1",
      occurred_at: NOW.toISOString(),
      workspace_id: WS,
      conversation_id: "conv-1",
      contact_id: "contact-1",
      channel: { type: "messenger", inbox_id: "inbox-1" },
      message: { id: "msg-1", content: { kind: "text", text: "hi" } },
    })
    expect(input.payload).not.toHaveProperty("sender")
    expect(input.payload).not.toHaveProperty("error")
    expect(result).toEqual([
      { id: "delivery-w1", createdAt: NOW, webhookId: "w1", workspaceId: WS },
      { id: "delivery-w2", createdAt: NOW, webhookId: "w2", workspaceId: WS },
    ])
  })

  test("only webhooks subscribed to this event and inbox are recorded", async () => {
    mocks.cacheGet.mockResolvedValue({
      received: [
        allInboxes("all"),
        {
          webhookId: "other",
          inboxScope: "selected",
          inboxIds: new Set(["x"]),
        },
      ],
      sent: [allInboxes("sent-only")],
    })

    await webhookDeliveryService.recordMessageEvent({
      ...base,
      event: "received",
    })

    expect(mocks.recordWebhookDeliveries.mock.calls[0][0].webhookIds).toEqual([
      "all",
    ])
  })

  test("a duplicate record (nothing inserted) enqueues nothing", async () => {
    mocks.cacheGet.mockResolvedValue({ received: [allInboxes("w1")] })
    mocks.recordWebhookDeliveries.mockResolvedValue([])

    expect(
      await webhookDeliveryService.recordMessageEvent({
        ...base,
        event: "received",
      }),
    ).toEqual([])
  })

  test("sent carries the sender, naming a member only when someone listens", async () => {
    mocks.cacheGet.mockResolvedValue({ sent: [allInboxes("w1")] })
    mocks.listNames.mockResolvedValue([{ id: "user-1", name: "Ann" }])

    await webhookDeliveryService.recordMessageEvent({
      ...base,
      event: "sent",
      sender: { type: "user", userId: "user-1" },
    })

    expect(mocks.listNames).toHaveBeenCalledWith(["user-1"])
    expect(
      mocks.recordWebhookDeliveries.mock.calls[0][0].payload.sender,
    ).toEqual({
      type: "user",
      id: "user-1",
      name: "Ann",
    })
  })

  test.each([
    ["bot", "bot"],
    ["api", "api"],
    ["system", "system"],
    ["external", "external"],
  ] as const)("a %s sender has no id or name and no user lookup", async (type) => {
    mocks.cacheGet.mockResolvedValue({ sent: [allInboxes("w1")] })

    await webhookDeliveryService.recordMessageEvent({
      ...base,
      event: "sent",
      sender: { type, userId: null },
    })

    expect(mocks.listNames).not.toHaveBeenCalled()
    expect(
      mocks.recordWebhookDeliveries.mock.calls[0][0].payload.sender,
    ).toEqual({
      type,
      id: null,
      name: null,
    })
  })

  test("no sender lookup happens for a sent event nobody subscribed to", async () => {
    mocks.cacheGet.mockResolvedValue({})

    await webhookDeliveryService.recordMessageEvent({
      ...base,
      event: "sent",
      sender: { type: "user", userId: "user-1" },
    })

    expect(mocks.listNames).not.toHaveBeenCalled()
  })

  test("failed carries the error and the event id of the failure", async () => {
    mocks.cacheGet.mockResolvedValue({ failed: [allInboxes("w1")] })

    await webhookDeliveryService.recordMessageEvent({
      ...base,
      event: "failed",
      error: { code: "131047", title: "Re-engagement message" },
    })

    const [input] = mocks.recordWebhookDeliveries.mock.calls[0]
    expect(input.eventId).toBe("message_failed-msg-1")
    expect(input.payload.error).toEqual({
      code: "131047",
      title: "Re-engagement message",
    })
  })

  test("the tap descriptor makes the content a button reply", async () => {
    mocks.cacheGet.mockResolvedValue({ received: [allInboxes("w1")] })

    await webhookDeliveryService.recordMessageEvent({
      ...base,
      event: "received",
      tap: { title: "Yes" },
    })

    expect(
      mocks.recordWebhookDeliveries.mock.calls[0][0].payload.message.content,
    ).toMatchObject({ kind: "button_reply", title: "Yes" })
  })

  test("a failed subscription lookup throws so the caller can retry", async () => {
    mocks.cacheGet.mockRejectedValue(new Error("db down"))

    await expect(
      webhookDeliveryService.recordMessageEvent({ ...base, event: "received" }),
    ).rejects.toThrow("db down")
    expect(mocks.recordWebhookDeliveries).not.toHaveBeenCalled()
  })

  test("a failed insert throws", async () => {
    mocks.cacheGet.mockResolvedValue({ received: [allInboxes("w1")] })
    mocks.recordWebhookDeliveries.mockRejectedValue(new Error("insert failed"))

    await expect(
      webhookDeliveryService.recordMessageEvent({ ...base, event: "received" }),
    ).rejects.toThrow("insert failed")
  })
})

describe("history", () => {
  const row = (id: string, createdAt: string) => ({
    id,
    createdAt: new Date(createdAt),
  })

  test("asks for one extra row to know whether a next page exists, limited to 3 days", async () => {
    mocks.listWebhookDeliveries.mockResolvedValue([
      row("3", "2026-12-23T11:00:00.000Z"),
      row("2", "2026-12-23T10:00:00.000Z"),
      row("1", "2026-12-23T09:00:00.000Z"),
    ])

    const page = await webhookDeliveryService.listHistory({
      workspaceId: WS,
      webhookId: "w1",
      limit: 2,
      now: NOW,
    })

    const [query] = mocks.listWebhookDeliveries.mock.calls[0]
    expect(query.limit).toBe(3)
    expect(query.createdAfter).toEqual(new Date("2026-12-20T12:00:00.000Z"))
    expect(page.items.map((item) => item.id)).toEqual(["3", "2"])
    expect(page.nextCursor).not.toBeNull()
  })

  test("the cursor round-trips into the next query and the last page has none", async () => {
    mocks.listWebhookDeliveries.mockResolvedValueOnce([
      row("3", "2026-12-23T11:00:00.000Z"),
      row("2", "2026-12-23T10:00:00.000Z"),
    ])
    const first = await webhookDeliveryService.listHistory({
      workspaceId: WS,
      webhookId: "w1",
      limit: 1,
      now: NOW,
    })
    mocks.listWebhookDeliveries.mockResolvedValueOnce([
      row("2", "2026-12-23T10:00:00.000Z"),
    ])

    const second = await webhookDeliveryService.listHistory({
      workspaceId: WS,
      webhookId: "w1",
      limit: 1,
      now: NOW,
      cursor: first.nextCursor ?? undefined,
    })

    expect(mocks.listWebhookDeliveries.mock.calls[1][0].cursor).toEqual({
      createdAt: new Date("2026-12-23T11:00:00.000Z"),
      id: "3",
    })
    expect(second.nextCursor).toBeNull()
  })

  test.each([
    "!!!",
    "bm90LWEtY3Vyc29y",
  ])("rejects the invalid cursor %j", async (cursor) => {
    await expect(
      webhookDeliveryService.listHistory({
        workspaceId: WS,
        webhookId: "w1",
        limit: 10,
        cursor,
      }),
    ).rejects.toMatchObject({
      code: "invalidCursor",
      httpStatusCode: 400,
    })
  })

  test.each([
    0, -5, 0.4,
  ])("a limit of %s still reads one row", async (limit) => {
    mocks.listWebhookDeliveries.mockResolvedValue([])
    await webhookDeliveryService.listHistory({
      workspaceId: WS,
      webhookId: "w1",
      limit,
    })
    expect(mocks.listWebhookDeliveries.mock.calls[0][0].limit).toBe(2)
  })

  test("caps the page size", async () => {
    mocks.listWebhookDeliveries.mockResolvedValue([])
    await webhookDeliveryService.listHistory({
      workspaceId: WS,
      webhookId: "w1",
      limit: 10_000,
    })
    expect(mocks.listWebhookDeliveries.mock.calls[0][0].limit).toBe(101)
  })
})

describe("resend", () => {
  const scope = {
    id: "d1",
    createdAt: new Date("2026-12-22T12:00:00.000Z"),
    webhookId: "w1",
    workspaceId: WS,
  }

  const created = {
    outcome: "created",
    key: { id: "d2", createdAt: NOW },
  }
  const resent = { id: "d2", createdAt: NOW, webhookId: "w1", workspaceId: WS }

  test("returns the new delivery and wakes the worker for it", async () => {
    mocks.insertWebhookDeliveryResend.mockResolvedValue(created)

    expect(await webhookDeliveryService.resend({ ...scope, now: NOW })).toEqual(
      resent,
    )
    expect(mocks.enqueueWebhookDeliveries).toHaveBeenCalledWith([resent])
  })

  test("a lost wake-up is logged, not failed: the sweeper still delivers the row", async () => {
    mocks.insertWebhookDeliveryResend.mockResolvedValue(created)
    mocks.enqueueWebhookDeliveries.mockRejectedValueOnce(
      new Error("redis down"),
    )

    expect(await webhookDeliveryService.resend({ ...scope, now: NOW })).toEqual(
      resent,
    )
    expect(mocks.warn).toHaveBeenCalledTimes(1)
  })

  test("a missing delivery is not found", async () => {
    mocks.insertWebhookDeliveryResend.mockResolvedValue({
      outcome: "refused",
      reason: "notFound",
    })
    await expect(
      webhookDeliveryService.resend({ ...scope, now: NOW }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })

  test.each([
    ["notTerminal", "webhookDeliveryInProgress"],
    ["webhookUnavailable", "webhookUnavailable"],
    ["liveCopyExists", "webhookDeliveryAlreadyQueued"],
  ] as const)("a refusal for %s is a conflict with its own code", async (reason, code) => {
    mocks.insertWebhookDeliveryResend.mockResolvedValue({
      outcome: "refused",
      reason,
    })
    await expect(
      webhookDeliveryService.resend({ ...scope, now: NOW }),
    ).rejects.toMatchObject({ httpStatusCode: 409, code })
    expect(mocks.enqueueWebhookDeliveries).not.toHaveBeenCalled()
  })

  test("is refused past the retention window without touching the database", async () => {
    await expect(
      webhookDeliveryService.resend({
        ...scope,
        createdAt: new Date("2026-12-19T12:00:00.000Z"),
        now: NOW,
      }),
    ).rejects.toThrow("Delivery not found")
    expect(mocks.insertWebhookDeliveryResend).not.toHaveBeenCalled()
  })
})

describe("claim, settle and expiry", () => {
  test("expireStale fails live rows older than 6 hours", async () => {
    mocks.expireStaleWebhookDeliveries.mockResolvedValue(4)

    expect(await webhookDeliveryService.expireStale(500, NOW)).toBe(4)
    expect(mocks.expireStaleWebhookDeliveries.mock.calls[0][0]).toMatchObject({
      createdBefore: new Date("2026-12-23T06:00:00.000Z"),
      limit: 500,
    })
  })

  test("listDue reads due rows without claiming them", async () => {
    const due = [
      {
        id: "d1",
        createdAt: NOW,
        webhookId: "w1",
        workspaceId: WS,
        attemptCount: 1,
      },
    ]
    mocks.listDueWebhookDeliveries.mockResolvedValue({ rows: due, next: null })

    expect(await webhookDeliveryService.listDue(200)).toEqual({
      rows: due,
      next: null,
    })
    expect(mocks.listDueWebhookDeliveries).toHaveBeenCalledWith(
      { after: undefined, limit: 200 },
      expect.anything(),
    )
    expect(mocks.claimWebhookDelivery).not.toHaveBeenCalled()
  })

  test("settle returns false when this worker lost the claim", async () => {
    mocks.settleWebhookDelivery.mockResolvedValue(false)
    expect(
      await webhookDeliveryService.settle({
        id: "d1",
        createdAt: NOW,
        webhookId: "w1",
        workspaceId: WS,
        claimToken: "stale",
        settlement: { outcome: "succeeded", lastResponseStatus: 200 },
      }),
    ).toBe(false)
  })

  test("get throws not found for a missing delivery", async () => {
    mocks.getWebhookDelivery.mockResolvedValue(null)
    await expect(
      webhookDeliveryService.get({
        id: "d1",
        createdAt: NOW,
        webhookId: "w1",
        workspaceId: WS,
      }),
    ).rejects.toThrow("Delivery not found")
  })
})
