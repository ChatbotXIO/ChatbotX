// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  cacheGet: vi.fn(),
  enqueue: vi.fn(),
  findWithAttachments: vi.fn(),
  recordMessageEvent: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueWebhookDeliveries: mocks.enqueue,
}))
vi.mock("../src/logger", () => ({ logger: { warn: mocks.warn } }))
vi.mock("../src/message/service", () => ({
  messageService: { findWithAttachments: mocks.findWithAttachments },
}))
vi.mock("../src/webhook/delivery-service", () => ({
  webhookDeliveryService: { recordMessageEvent: mocks.recordMessageEvent },
}))
vi.mock("../src/webhook/message-subscriptions", () => ({
  messageSubscriptionCache: { get: mocks.cacheGet },
  subscribedWebhookIds: (
    byEvent: Record<string, { webhookId: string }[]>,
    event: string,
  ) => (byEvent[event] ?? []).map((s) => s.webhookId),
}))

const {
  recordMessageWebhookEvent,
  recordMessageWebhookEventBestEffort,
  recordStoredMessageWebhookEventBestEffort,
} = await import("../src/webhook/message-event-recorder")
const { toMessageEventError } = await import(
  "../src/webhook/message-event-payload"
)

const ref = {
  channelType: "whatsapp",
  contactId: "contact-1",
  conversationId: "conv-1",
  createdAt: "2026-12-23T10:00:00.000Z",
  inboxId: "inbox-1",
  messageId: "msg-1",
  workspaceId: "ws-1",
}
const row = { id: "msg-1", senderType: "bot", senderId: null, attachments: [] }
const received = {
  event: "received" as const,
  channelType: "whatsapp",
  contactId: "contact-1",
  conversationId: "conv-1",
  inboxId: "inbox-1",
  message: row,
  occurredAt: new Date(),
  workspaceId: "ws-1",
} as never

describe("toMessageEventError", () => {
  test.each([
    [{ code: 131_047, message: "Re-engagement", statusCode: 400 }, "131047"],
    [{ code: -1, message: "Unknown error." }, null],
    [{ code: 0, message: "Twilio error" }, null],
    [{ code: "131026", title: "Undeliverable" }, "131026"],
    ["not an object", null],
  ])("maps %j to code %s", (input, code) => {
    expect(toMessageEventError(input).code).toBe(code)
  })

  test("keeps a short title and never copies the raw body", () => {
    const error = toMessageEventError({
      code: 1,
      message: "x".repeat(500),
      error_data: { details: "secret" },
    })
    expect(error.title).toHaveLength(256)
    expect(JSON.stringify(error)).not.toContain("secret")
  })
})

describe("recordMessageWebhookEvent", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.recordMessageEvent.mockResolvedValue([{ id: "d1" }])
  })

  test("enqueues the recorded deliveries", async () => {
    await recordMessageWebhookEvent(received)
    expect(mocks.enqueue).toHaveBeenCalledWith([{ id: "d1" }])
  })

  test("throws when the recording fails (the inbound job retries)", async () => {
    mocks.recordMessageEvent.mockRejectedValue(new Error("db down"))
    await expect(recordMessageWebhookEvent(received)).rejects.toThrow("db down")
  })

  test("a lost enqueue only warns", async () => {
    mocks.enqueue.mockRejectedValue(new Error("redis down"))
    await expect(recordMessageWebhookEvent(received)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("the best-effort variant never throws", async () => {
    mocks.recordMessageEvent.mockRejectedValue(new Error("db down"))
    await expect(
      recordMessageWebhookEventBestEffort(received),
    ).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })
})

describe("recordStoredMessageWebhookEventBestEffort", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.recordMessageEvent.mockResolvedValue([])
    mocks.findWithAttachments.mockResolvedValue(row)
  })

  test("reads nothing when no webhook listens", async () => {
    mocks.cacheGet.mockResolvedValue({})
    await recordStoredMessageWebhookEventBestEffort(ref, { event: "sent" })
    expect(mocks.findWithAttachments).not.toHaveBeenCalled()
    expect(mocks.recordMessageEvent).not.toHaveBeenCalled()
  })

  test("records message_sent with the stored sender", async () => {
    mocks.cacheGet.mockResolvedValue({ sent: [{ webhookId: "w1" }] })
    await recordStoredMessageWebhookEventBestEffort(ref, { event: "sent" })
    expect(mocks.recordMessageEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "sent",
        sender: { type: "bot", userId: null },
        message: row,
      }),
    )
  })

  test("a member sender carries the user id", async () => {
    mocks.cacheGet.mockResolvedValue({ sent: [{ webhookId: "w1" }] })
    mocks.findWithAttachments.mockResolvedValue({
      ...row,
      senderType: "user",
      senderId: "user-1",
    })
    await recordStoredMessageWebhookEventBestEffort(ref, { event: "sent" })
    expect(mocks.recordMessageEvent).toHaveBeenCalledWith(
      expect.objectContaining({ sender: { type: "user", userId: "user-1" } }),
    )
  })

  test("records message_failed with the public error", async () => {
    mocks.cacheGet.mockResolvedValue({ failed: [{ webhookId: "w1" }] })
    await recordStoredMessageWebhookEventBestEffort(ref, {
      event: "failed",
      error: { code: 131_047, message: "Re-engagement" },
    })
    expect(mocks.recordMessageEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "failed",
        error: { code: "131047", title: "Re-engagement" },
      }),
    )
  })

  test("skips a message that is gone", async () => {
    mocks.cacheGet.mockResolvedValue({ read: [{ webhookId: "w1" }] })
    mocks.findWithAttachments.mockResolvedValue(null)
    await recordStoredMessageWebhookEventBestEffort(ref, { event: "read" })
    expect(mocks.recordMessageEvent).not.toHaveBeenCalled()
  })

  test("never throws when the subscription lookup fails", async () => {
    mocks.cacheGet.mockRejectedValue(new Error("redis down"))
    await expect(
      recordStoredMessageWebhookEventBestEffort(ref, { event: "sent" }),
    ).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })
})
