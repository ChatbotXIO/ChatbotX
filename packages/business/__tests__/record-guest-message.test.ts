import { beforeEach, describe, expect, test, vi } from "vitest"

const calls = vi.hoisted(() => [] as string[])
const mocks = vi.hoisted(() => ({
  invalidateTracking: vi.fn(),
  isOriginCandidate: vi.fn(),
  loggerWarn: vi.fn(),
  recordInboundActivity: vi.fn(),
  reopenOnContactMessage: vi.fn(),
  resolveForMessage: vi.fn(),
  resolveLastUserInputTracking: vi.fn(),
  unblockIfBlocked: vi.fn(),
}))

vi.mock("../src/contact-activity/origin", () => ({
  isOriginCandidate: mocks.isOriginCandidate,
}))
vi.mock("../src/contact-activity/web-touch", () => ({
  webTouchService: { resolveForMessage: mocks.resolveForMessage },
}))
vi.mock("../src/contact-inbox/last-user-input", () => ({
  resolveLastUserInputTracking: mocks.resolveLastUserInputTracking,
}))
vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { invalidateTracking: mocks.invalidateTracking },
}))
vi.mock("../src/contact/service", () => ({
  contactService: { unblockIfBlocked: mocks.unblockIfBlocked },
}))
vi.mock("../src/conversation/service", () => ({
  conversationService: {
    recordInboundActivity: mocks.recordInboundActivity,
    reopenOnContactMessage: mocks.reopenOnContactMessage,
  },
}))
vi.mock("../src/logger", () => ({ logger: { warn: mocks.loggerWarn } }))

const { recordGuestMessage } = await import(
  "../src/integration-webchat/record-guest-message"
)

const createdAt = new Date("2026-12-11T10:00:00.000Z")
const now = new Date("2026-12-11T10:00:01.000Z")
const contact = { id: "contact-1" }
const contactInbox = {
  contactId: "contact-1",
  id: "ci-1",
  webchatParentUrl: "https://shop.example.com/old",
}
const conversation = {
  createdAt,
  firstCustomerMessageAt: null,
  id: "conv-1",
  sourceId: null,
  workspaceId: "ws-1",
}
const message = {
  attachments: [{ fileType: "image", originPath: "public/a.png" }],
  contentType: "text",
  createdAt,
  text: "hi",
}
const guestTouches = [{ referenceId: "1", referenceType: "webPage" }]

const run = (overrides: Record<string, unknown> = {}) =>
  recordGuestMessage({
    contact,
    contactInbox,
    conversation,
    guestWebTouches: guestTouches,
    message,
    now,
    parentUrl: "https://shop.example.com/new",
    storageUrl: "https://storage.example.test",
    ...overrides,
  } as never)

beforeEach(() => {
  vi.clearAllMocks()
  calls.length = 0
  mocks.isOriginCandidate.mockReturnValue(true)
  mocks.resolveForMessage.mockImplementation(() => {
    calls.push("resolve")
    return Promise.resolve({ changed: ["changed"], full: ["full"] })
  })
  mocks.reopenOnContactMessage.mockImplementation(() => {
    calls.push("reopen")
    return Promise.resolve()
  })
  mocks.resolveLastUserInputTracking.mockReturnValue({
    lastUserInput: "hi",
    lastUserInputType: "text",
  })
  mocks.recordInboundActivity.mockImplementation(() => {
    calls.push("activity")
    return Promise.resolve({ trackingInvalidation: null, archivedAt: null })
  })
  mocks.unblockIfBlocked.mockImplementation(() => {
    calls.push("unblock")
    return Promise.resolve(null)
  })
})

describe("recordGuestMessage", () => {
  test("resolves the page set, records the activity, reopens, then lifts a block, in that order", async () => {
    await run()

    expect(calls).toEqual(["resolve", "activity", "reopen", "unblock"])
  })

  test("resolves the page set against the stored one, with the guest's known set and the origin rule", async () => {
    await run()

    expect(mocks.isOriginCandidate).toHaveBeenCalledWith(
      conversation,
      createdAt,
    )
    expect(mocks.resolveForMessage).toHaveBeenCalledWith({
      currentUrl: "https://shop.example.com/new",
      knownFullSet: guestTouches,
      previousUrl: "https://shop.example.com/old",
      wantFullSet: true,
      workspaceId: "ws-1",
    })
  })

  test("reopens with the stored message's own date (not now), the conversation, its workspace and the webhook trigger context", async () => {
    expect(createdAt.getTime()).not.toBe(now.getTime())

    await run()

    expect(mocks.reopenOnContactMessage).toHaveBeenCalledTimes(1)
    expect(mocks.reopenOnContactMessage).toHaveBeenCalledWith({
      conversation: { id: conversation.id, archivedAt: null },
      messageCreatedAt: createdAt,
      messageDatedByPlatform: false,
      triggerContext: {
        triggerHandler: "createWebchatMessageAction",
        triggerSource: "webhook",
        triggerType: "message_received",
      },
      workspaceId: "ws-1",
    })
  })

  test("reopens from the archivedAt the activity write read back, not the caller's snapshot", async () => {
    const freshArchivedAt = new Date(createdAt.getTime() - 1000)
    mocks.recordInboundActivity.mockResolvedValueOnce({
      trackingInvalidation: null,
      archivedAt: freshArchivedAt,
    })

    await run()

    expect(mocks.reopenOnContactMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: { id: conversation.id, archivedAt: freshArchivedAt },
        messageCreatedAt: createdAt,
      }),
    )
  })

  test("maps the message into the activity: touches, origin, times, the last-input spread and the parent url", async () => {
    await run()

    expect(mocks.resolveLastUserInputTracking).toHaveBeenCalledWith({
      attachments: message.attachments,
      contentType: "text",
      storageUrl: "https://storage.example.test",
      text: "hi",
    })
    expect(mocks.recordInboundActivity).toHaveBeenCalledWith({
      at: createdAt,
      contactId: "contact-1",
      contactInboxId: "ci-1",
      contactLastReadAt: now,
      contactRepliedAt: createdAt,
      conversationId: "conv-1",
      origin: { conversation, webTouches: ["full"] },
      tracking: {
        contactLastReadAt: now,
        firstInteractionAt: createdAt,
        lastIncomingMessageAt: createdAt,
        lastMessageAt: createdAt,
        lastUserInput: "hi",
        lastUserInputType: "text",
        webchatParentUrl: "https://shop.example.com/new",
      },
      webTouches: ["changed"],
      workspaceId: "ws-1",
    })
  })

  test("no parent url leaves webchatParentUrl out of the tracking", async () => {
    await run({ parentUrl: undefined })

    const [{ tracking }] = mocks.recordInboundActivity.mock.calls[0] as [
      { tracking: Record<string, unknown> },
    ]
    expect("webchatParentUrl" in tracking).toBe(false)
  })

  test("invalidates the tracking cache only when the activity returns an invalidation", async () => {
    await run()
    expect(mocks.invalidateTracking).not.toHaveBeenCalled()

    const invalidation = { contactId: "contact-1" }
    mocks.recordInboundActivity.mockResolvedValueOnce({
      trackingInvalidation: invalidation,
      archivedAt: null,
    })
    await run()
    expect(mocks.invalidateTracking).toHaveBeenCalledWith(invalidation)
  })

  test("an unblock failure is logged and swallowed", async () => {
    const failure = new Error("boom")
    mocks.unblockIfBlocked.mockRejectedValueOnce(failure)

    await expect(run()).resolves.toBeUndefined()

    expect(mocks.unblockIfBlocked).toHaveBeenCalledWith(
      { id: "contact-1", workspaceId: "ws-1" },
      contact,
    )
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      { channel: "webchat", contactId: "contact-1", err: failure },
      "Auto-unblock on webchat inbound message failed",
    )
  })
})
