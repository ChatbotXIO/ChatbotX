import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  trigger: vi.fn(),
  webhook: vi.fn(),
  logError: vi.fn(),
}))

vi.mock("../src/trigger/emitter", () => ({
  TriggerEventEmitter: { channelOrderCreated: mocks.trigger },
}))
vi.mock("../src/webhook/emitter", () => ({
  WebhookEventEmitter: { channelOrderCreated: mocks.webhook },
}))
vi.mock("../src/logger", () => ({
  logger: { error: mocks.logError, warn: vi.fn(), info: vi.fn() },
}))

const { emitChannelOrderCreated } = await import("../src/event-dispatcher")

const metadata = {
  channel: "messenger",
  inboxId: "inbox-1",
  conversationId: "conv-1",
  messageId: "msg-1",
  amountText: "$124.00",
}

describe("emitChannelOrderCreated", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.trigger.mockResolvedValue(undefined)
    mocks.webhook.mockResolvedValue(undefined)
  })

  test("a failed trigger enqueue is logged, does not reject, and the webhook still gets the event", async () => {
    mocks.trigger.mockRejectedValue(new Error("queue down"))

    await expect(
      emitChannelOrderCreated("ws-1", "contact-1", metadata, "ci-1"),
    ).resolves.toBeUndefined()

    expect(mocks.webhook).toHaveBeenCalledWith(
      "ws-1",
      "contact-1",
      metadata,
      "ci-1",
    )
    expect(mocks.logError).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      "Failed to emit event: channelOrderCreated",
    )
  })

  test("a failed webhook enqueue does not stop the trigger event either", async () => {
    mocks.webhook.mockRejectedValue(new Error("queue down"))

    await expect(
      emitChannelOrderCreated("ws-1", "contact-1", metadata, "ci-1"),
    ).resolves.toBeUndefined()

    expect(mocks.trigger).toHaveBeenCalledOnce()
  })
})
