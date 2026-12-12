import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockAssertModeratable,
  mockChatQueueAdd,
  mockContactInboxFindBy,
  mockConversationFindByOrFail,
  mockFindById,
  mockLikeFenceNext,
} = vi.hoisted(() => ({
  mockAssertModeratable: vi.fn(),
  mockChatQueueAdd: vi.fn().mockResolvedValue(undefined),
  mockContactInboxFindBy: vi.fn(),
  mockConversationFindByOrFail: vi.fn(),
  mockFindById: vi.fn(),
  mockLikeFenceNext: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  commentLikeFence: { next: mockLikeFenceNext },
  contactInboxService: { findBy: mockContactInboxFindBy },
  conversationService: { findByOrFail: mockConversationFindByOrFail },
  messageService: { assertModeratable: mockAssertModeratable },
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {},
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: vi.fn().mockResolvedValue({
    findById: mockFindById,
  }),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  ChatJobAction: { changeChannelMessageState: "changeChannelMessageState" },
  chatQueue: { add: mockChatQueueAdd },
}))

vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: {
    bindArgsSchemas: () => ({
      inputSchema: () => ({
        action: (fn: (...args: unknown[]) => unknown) => fn,
      }),
    }),
  },
}))

const { changeMessageAttributes } = await import(
  "../src/features/messages/actions/change-message-attributes.action"
)

const createdAt = new Date("2026-01-01T00:00:00Z")
const conversation = { id: "conv-1", workspaceId: "ws-1" }

describe("changeMessageAttributes", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAssertModeratable.mockReset()
    mockConversationFindByOrFail.mockResolvedValue(conversation)
    mockFindById.mockResolvedValue({
      id: "msg-1",
      conversationId: "conv-1",
      createdAt,
      messageType: "outgoing",
      contactInboxId: "ci-1",
    })
    mockContactInboxFindBy.mockResolvedValue({ id: "ci-1" })
  })

  test("a message the review guard refuses is neither fenced nor queued", async () => {
    const refusal = new Error("review message")
    mockAssertModeratable.mockImplementation(() => {
      throw refusal
    })

    await expect(
      changeMessageAttributes({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        parsedInput: { messageId: "msg-1", createdAt, liked: true } as never,
      }),
    ).rejects.toBe(refusal)

    expect(mockAssertModeratable).toHaveBeenCalledWith({
      conversation,
      message: expect.objectContaining({ id: "msg-1" }),
      operation: "changeState",
    })
    expect(mockLikeFenceNext).not.toHaveBeenCalled()
    expect(mockChatQueueAdd).not.toHaveBeenCalled()
  })

  test("queues the state change when the guard allows it", async () => {
    mockLikeFenceNext.mockResolvedValue(3)

    await changeMessageAttributes({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      parsedInput: { messageId: "msg-1", createdAt, liked: true } as never,
    })

    expect(mockChatQueueAdd).toHaveBeenCalledTimes(1)
  })
})
