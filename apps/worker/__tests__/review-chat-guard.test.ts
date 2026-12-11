// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  replyByOutboundAutomatedResponse: vi.fn(),
  findByIdWithContactUnscoped: vi.fn(),
  skipIfBroadcastNotSendable: vi.fn(),
  listContactInbox: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/automated-response", () => ({
  replyByOutboundAutomatedResponse: mocks.replyByOutboundAutomatedResponse,
}))
vi.mock("../src/lib/logger", () => ({
  logger: {
    warn: mocks.warn,
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))
vi.mock("../src/chat/utils/broadcast-sendable-guard", () => ({
  skipIfBroadcastNotSendable: mocks.skipIfBroadcastNotSendable,
}))

const { checkReviewChatJob } = await import(
  "../src/chat/utils/review-chat-guard"
)
const { checkOutboundAutomatedResponse } = await import(
  "../src/chat/handlers/outbound-automated-response"
)

const review = { id: "conv-1", sourceId: "review:11640681410281472" }
const post = { id: "conv-2", sourceId: "123_456" }
const dm = { id: "conv-3", sourceId: null }
const createdAt = new Date("2026-12-01T10:00:00.000Z")
const replyMessage = {
  id: "msg-1",
  type: "comment",
  messageType: "outgoing",
  parentId: "comment-1",
  parentCreatedAt: createdAt,
  contentAttributes: null,
} as const

describe("checkReviewChatJob", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a public reply to a comment of a review thread is allowed", () => {
    expect(
      checkReviewChatJob({
        action: "sendChannelMessage",
        conversation: review,
        message: replyMessage,
      }),
    ).toBeNull()
    expect(mocks.warn).not.toHaveBeenCalled()
  })

  test.each([
    ["not a comment", { type: "message" }],
    ["no reply target", { parentId: null }],
    ["a private reply", { contentAttributes: { isPrivateReply: true } }],
    [
      "a caller-supplied replyToCommentId",
      { contentAttributes: { replyToCommentId: "x" } },
    ],
  ])("sendChannelMessage in a review thread is refused for %s and logged", (_name, overrides) => {
    expect(
      checkReviewChatJob({
        action: "sendChannelMessage",
        conversation: review,
        message: { ...replyMessage, ...overrides } as never,
      }),
    ).toEqual(expect.any(String))
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "sendChannelMessage",
        conversationId: "conv-1",
        messageId: "msg-1",
      }),
      "reviewChatJobRefused",
    )
  })

  test("a private reply is refused from any conversation when its parent is in a review thread", () => {
    expect(
      checkReviewChatJob({
        action: "sendChannelMessage",
        conversation: dm,
        message: replyMessage as never,
        privateReplyParentConversation: review,
      }),
    ).toEqual(expect.any(String))
    expect(
      checkReviewChatJob({
        action: "sendChannelMessage",
        conversation: dm,
        message: replyMessage as never,
        privateReplyParentConversation: post,
      }),
    ).toBeNull()
  })

  test.each([
    "sendFlowMessage",
    "sendChatMessage",
    "sendWhatsappTemplateMessage",
    "sendWhatsappTemplateToConversation",
    "sendMessengerTemplateMessage",
    "checkOutboundAutomatedResponse",
    "sendTyping",
  ] as const)("%s is never allowed in a review thread and always in the others", (action) => {
    expect(checkReviewChatJob({ action, conversation: review })).toEqual(
      expect.any(String),
    )
    expect(checkReviewChatJob({ action, conversation: post })).toBeNull()
    expect(checkReviewChatJob({ action, conversation: dm })).toBeNull()
  })

  const comment = {
    ...replyMessage,
    messageType: "incoming",
    sourceId: "comment-9",
  } as never
  const root = { ...comment, sourceId: "review-key" } as never

  test.each([
    "deleteChannelMessage",
    "changeChannelMessageState",
  ] as const)("%s refuses the review message and allows a comment when the review key is known", (action) => {
    const base = { action, conversation: review, reviewKey: "review-key" }
    expect(checkReviewChatJob({ ...base, message: root })).toBe("reviewRoot")
    expect(checkReviewChatJob({ ...base, message: comment })).toBeNull()
  })

  test.each([
    "deleteChannelMessage",
    "changeChannelMessageState",
  ] as const)("%s refuses when the review key is unknown", (action) => {
    expect(
      checkReviewChatJob({ action, conversation: review, message: comment }),
    ).toBe("reviewRoot")
  })
})

describe("checkOutboundAutomatedResponse", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const job = (conversation: { id: string; sourceId: string | null }) =>
    ({
      conversation,
      contactInbox: { id: "ci-1" },
      message: { id: "msg-1", text: "hi" },
    }) as never

  test("does nothing for a review thread", async () => {
    await checkOutboundAutomatedResponse(job(review))
    expect(mocks.replyByOutboundAutomatedResponse).not.toHaveBeenCalled()
  })

  test("runs for any other conversation", async () => {
    await checkOutboundAutomatedResponse(job(post))
    expect(mocks.replyByOutboundAutomatedResponse).toHaveBeenCalledOnce()
  })
})
