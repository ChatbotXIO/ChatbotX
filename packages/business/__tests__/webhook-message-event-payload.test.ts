import { describe, expect, test } from "vitest"
import { toPublicMessageContent } from "../src/message/public-content"
import {
  buildMessageEventPayload,
  messageEventPayloadSchema,
  webhookMessageId,
} from "../src/webhook/message-event-payload"

const base = {
  workspaceId: "1",
  conversationId: "2",
  contactId: "3",
  inboxId: "4",
  channelType: "messenger",
  messageId: "5",
  occurredAt: new Date("2026-12-23T12:00:00.000Z"),
} as const

const content = toPublicMessageContent({
  text: "hi",
  contentType: "text",
  contentAttributes: null,
  attachments: [],
})

describe("webhookMessageId", () => {
  test("joins the event id and the webhook id with a dash, and differs per event and per webhook", () => {
    const id = webhookMessageId("message_sent-5", "9")
    expect(id).toBe("message_sent-5-9")
    expect(id).not.toBe(webhookMessageId("message_sent-5", "10"))
    expect(id).not.toBe(webhookMessageId("message_read-5", "9"))
  })
})

describe("buildMessageEventPayload", () => {
  test("a received event has neither sender nor error and validates against its schema", () => {
    const payload = buildMessageEventPayload({
      ...base,
      event: "received",
      content,
    })

    expect(messageEventPayloadSchema.parse(payload)).toEqual(payload)
    expect(payload).toMatchObject({
      event: "message_received",
      event_id: "message_received-5",
    })
    expect(payload).not.toHaveProperty("sender")
    expect(payload).not.toHaveProperty("error")
  })

  test("a provider error title and code are bounded", () => {
    const payload = buildMessageEventPayload({
      ...base,
      event: "failed",
      content,
      error: { code: "c".repeat(500), title: "t".repeat(5000) },
    })

    expect(payload.error?.title).toHaveLength(256)
    expect(payload.error?.code).toHaveLength(64)
  })

  test("the worst-case payload stays under the ~20 KB guide", () => {
    const long = "é".repeat(100_000)
    const heavy = toPublicMessageContent({
      text: long,
      contentType: "text",
      contentAttributes: null,
      attachments: Array.from({ length: 100 }, (_, index) => ({
        id: String(index),
        fileType: "file" as const,
        mimeType: long,
        name: long,
        size: 1,
      })),
    })

    const payload = buildMessageEventPayload({
      ...base,
      event: "failed",
      content: heavy,
      error: { code: long, title: long },
    })

    expect(
      new TextEncoder().encode(JSON.stringify(payload)).length,
    ).toBeLessThan(20 * 1024)
  })
})
