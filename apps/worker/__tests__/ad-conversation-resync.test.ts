import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  resync: vi.fn(),
  warn: vi.fn(),
}))

class FakeChatbotXException extends Error {
  readonly code: string
  constructor(message: string, code = "notFound") {
    super(message)
    this.code = code
  }
}

vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueConversationMessageResync: mocks.enqueue,
}))
vi.mock("@chatbotx.io/channel-registry/coexist/contact-resync", () => ({
  MESSAGE_SYNC_IN_PROGRESS_CODE: "messageSyncInProgress",
  resyncConversationMessages: mocks.resync,
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: FakeChatbotXException,
}))
vi.mock("../src/lib/logger", () => ({ logger: { warn: mocks.warn } }))

const { runAdConversationResync, scheduleAdConversationResync } = await import(
  "../src/integration/handlers/coexist/ad-conversation-resync"
)

const adReferral = { source: "ADS", adId: "ad-1" }

const schedule = (
  channel: string,
  referral: Parameters<typeof scheduleAdConversationResync>[0]["referral"],
) =>
  scheduleAdConversationResync({
    workspaceId: "w1",
    conversationId: "c1",
    contactInbox: { id: "ci1", contactId: "ct1", channel },
    referral,
  })

describe("scheduleAdConversationResync", () => {
  beforeEach(() => {
    mocks.enqueue.mockReset().mockResolvedValue(undefined)
    mocks.warn.mockReset()
  })

  test("a Messenger contact from a paid ad schedules the thread read-back", async () => {
    await schedule("messenger", adReferral)

    expect(mocks.enqueue).toHaveBeenCalledWith({
      workspaceId: "w1",
      conversationId: "c1",
      contactId: "ct1",
      contactInboxId: "ci1",
    })
  })

  test("an organic ig.me link, no referral or another channel schedules nothing", async () => {
    await schedule("instagram", { source: "SHORTLINK", adId: "ad-1" })
    await schedule("messenger", null)
    await schedule("whatsapp", { ctwaClid: "clid" })

    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a failed enqueue is logged and does not fail the message", async () => {
    mocks.enqueue.mockRejectedValue(new Error("redis down"))

    await expect(schedule("messenger", adReferral)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalledOnce()
  })
})

describe("runAdConversationResync", () => {
  const data = {
    workspaceId: "w1",
    conversationId: "c1",
    contactId: "ct1",
    contactInboxId: "ci1",
  }

  beforeEach(() => {
    mocks.resync.mockReset().mockResolvedValue({ importedMessages: 1 })
    mocks.warn.mockReset()
  })

  test("reads back the recent page of the contact inbox's thread", async () => {
    await runAdConversationResync(data)

    expect(mocks.resync).toHaveBeenCalledWith({
      workspaceId: "w1",
      conversation: { id: "c1", contactId: "ct1" },
      contactInboxId: "ci1",
      depth: "recent",
    })
  })

  test("a refusal ends the run without a retry; anything else is retried", async () => {
    mocks.resync.mockRejectedValueOnce(new FakeChatbotXException("gone"))
    await expect(runAdConversationResync(data)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalledOnce()

    const outage = new Error("db down")
    mocks.resync.mockRejectedValueOnce(outage)
    await expect(runAdConversationResync(data)).rejects.toBe(outage)
  })

  test("a sync already running is retried: it may have read the thread before the ad's reply", async () => {
    const busy = new FakeChatbotXException("syncing", "messageSyncInProgress")
    mocks.resync.mockRejectedValueOnce(busy)

    await expect(runAdConversationResync(data)).rejects.toBe(busy)
    expect(mocks.warn).not.toHaveBeenCalled()
  })
})
