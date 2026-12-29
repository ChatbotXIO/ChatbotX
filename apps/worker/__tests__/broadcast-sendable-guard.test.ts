import { beforeEach, describe, expect, test, vi } from "vitest"

const findSendableBroadcast = vi.fn()
const resolveSendAfterBroadcastStop = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  broadcastService: {
    findSendableBroadcast: (...args: unknown[]) =>
      findSendableBroadcast(...args),
    resolveSendAfterBroadcastStop: (...args: unknown[]) =>
      resolveSendAfterBroadcastStop(...args),
  },
}))
vi.mock("../src/lib/logger", () => ({ logger: { debug: vi.fn() } }))

const { skipIfBroadcastNotSendable } = await import(
  "../src/chat/utils/broadcast-sendable-guard"
)

const input = {
  broadcastId: "broadcast-1",
  contactId: "contact-1",
  handler: "test",
}

describe("skipIfBroadcastNotSendable", () => {
  beforeEach(() => {
    findSendableBroadcast.mockReset()
    resolveSendAfterBroadcastStop.mockReset()
  })

  test("a sendable broadcast goes on with a single read and no reset", async () => {
    findSendableBroadcast.mockResolvedValue({ id: "broadcast-1" })

    expect(await skipIfBroadcastNotSendable(input)).toBe(false)

    expect(findSendableBroadcast).toHaveBeenCalledTimes(1)
    expect(resolveSendAfterBroadcastStop).not.toHaveBeenCalled()
  })

  test("a stopped broadcast skips the send", async () => {
    findSendableBroadcast.mockResolvedValue(null)
    resolveSendAfterBroadcastStop.mockResolvedValue(false)

    expect(await skipIfBroadcastNotSendable(input)).toBe(true)

    expect(resolveSendAfterBroadcastStop).toHaveBeenCalledWith({
      broadcastId: "broadcast-1",
      contactKey: { contactId: "contact-1" },
    })
  })

  test("a send of a run resumed since the first read goes on", async () => {
    findSendableBroadcast.mockResolvedValue(null)
    resolveSendAfterBroadcastStop.mockResolvedValue(true)

    expect(await skipIfBroadcastNotSendable(input)).toBe(false)
  })
})
