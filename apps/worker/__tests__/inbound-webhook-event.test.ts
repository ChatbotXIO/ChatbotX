import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  best: vi.fn().mockResolvedValue(undefined),
  strict: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/business", () => ({
  recordMessageWebhookEvent: mocks.strict,
  recordMessageWebhookEventBestEffort: mocks.best,
}))

const { buildInboundWebhookEvent } = await import(
  "../src/integration/handlers/inbound-webhook-event"
)

const message = { id: "msg-1", createdAt: new Date("2026-12-23T10:00:00Z") }
const saved = (overrides: Record<string, unknown> = {}) =>
  ({
    inbox: { id: "inbox-1", workspaceId: "ws-1", channel: "telegram" },
    contactInbox: { contactId: "contact-1", channel: "telegram" },
    conversation: { id: "conv-1", sourceId: null },
    incomingMessage: { messageType: "incoming" },
    message,
    isNew: true,
    isJobRetry: false,
    isExternalEcho: false,
    ...overrides,
  }) as never

describe("buildInboundWebhookEvent", () => {
  beforeEach(() => vi.clearAllMocks())

  test("records a new incoming direct message once", async () => {
    const record = buildInboundWebhookEvent(saved())
    await record()
    expect(mocks.strict).toHaveBeenCalledTimes(1)
    expect(mocks.strict).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "received",
        conversationId: "conv-1",
        contactId: "contact-1",
        inboxId: "inbox-1",
        channelType: "telegram",
        occurredAt: message.createdAt,
      }),
    )
  })

  test("a stored duplicate records nothing unless the job is a retry", async () => {
    await buildInboundWebhookEvent(saved({ isNew: false }))()
    expect(mocks.strict).not.toHaveBeenCalled()
    await buildInboundWebhookEvent(saved({ isNew: false, isJobRetry: true }))()
    expect(mocks.strict).toHaveBeenCalledTimes(1)
  })

  test("a recording failure rethrows so the job retries", async () => {
    mocks.strict.mockRejectedValueOnce(new Error("db down"))
    await expect(buildInboundWebhookEvent(saved())()).rejects.toThrow("db down")
  })

  test("passes the button tap descriptor", async () => {
    await buildInboundWebhookEvent(saved({ tap: { title: "Yes" } }))()
    expect(mocks.strict).toHaveBeenCalledWith(
      expect.objectContaining({ tap: { title: "Yes" } }),
    )
  })

  test.each([
    [
      "a comment conversation",
      { conversation: { id: "c", sourceId: "post-1" } },
    ],
    [
      "a review conversation",
      { conversation: { id: "c", sourceId: "review:1" } },
    ],
    [
      "a comment message",
      { incomingMessage: { messageType: "incoming", type: "comment" } },
    ],
    ["an activity", { incomingMessage: { messageType: "activity" } }],
  ])("announces nothing for %s", async (_name, overrides) => {
    await buildInboundWebhookEvent(saved(overrides))()
    expect(mocks.strict).not.toHaveBeenCalled()
    expect(mocks.best).not.toHaveBeenCalled()
  })

  test("an external echo is message_sent from `external`, best effort", async () => {
    const record = buildInboundWebhookEvent(
      saved({
        incomingMessage: { messageType: "outgoing" },
        isExternalEcho: true,
      }),
    )
    await record()
    expect(mocks.best).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "sent",
        sender: { type: "external", userId: null },
      }),
    )
    expect(mocks.strict).not.toHaveBeenCalled()
  })

  test("an own-send echo or an unmatched echo records nothing", async () => {
    await buildInboundWebhookEvent(
      saved({ incomingMessage: { messageType: "outgoing" } }),
    )()
    expect(mocks.best).not.toHaveBeenCalled()
  })
})
