import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockQueueWorkspaceRealtimeEvent,
  mockChatQueueAdd,
  mockContactInboxFindByIdForWorkspace,
  mockConversationFindByOrFail,
  mockDeleteById,
  mockDeleteBySourceId,
  mockFindById,
  mockAssertModeratable,
} = vi.hoisted(() => ({
  mockQueueWorkspaceRealtimeEvent: vi.fn().mockResolvedValue(undefined),
  mockChatQueueAdd: vi.fn().mockResolvedValue(undefined),
  mockContactInboxFindByIdForWorkspace: vi.fn(),
  mockConversationFindByOrFail: vi.fn(),
  mockDeleteById: vi.fn(),
  mockDeleteBySourceId: vi.fn(),
  mockFindById: vi.fn(),
  mockAssertModeratable: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  queueWorkspaceRealtimeEvent: mockQueueWorkspaceRealtimeEvent,
  contactInboxService: {
    findByIdForWorkspace: mockContactInboxFindByIdForWorkspace,
  },
  conversationService: { findByOrFail: mockConversationFindByOrFail },
  messageService: {
    delete: ({ sourceId }: { sourceId?: string | null }) =>
      sourceId ? mockDeleteBySourceId(sourceId) : mockDeleteById(),
    findWithAttachments: mockFindById,
    assertModeratable: mockAssertModeratable,
  },
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {},
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: vi.fn().mockResolvedValue({
    findById: mockFindById,
    deleteById: mockDeleteById,
    deleteBySourceId: mockDeleteBySourceId,
  }),
}))

vi.mock("@chatbotx.io/realtime-protocol", () => ({
  RealtimeEventType: { messageDeleted: "messageDeleted" },
  // The mocked conversation below carries no assignedUserId/assignedInboxTeamId,
  // so the real routeForConversation would resolve to this same empty route —
  // hardcoding it here keeps this test independent of that function's own
  // (separately tested) logic.
  routeForConversation: () => ({ assignedTeamIds: [], assignedUserIds: [] }),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  ChatJobAction: { deleteChannelMessage: "deleteChannelMessage" },
  chatQueue: { add: mockChatQueueAdd },
}))

vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: {
    bindArgsSchemas: () => ({
      inputSchema: () => ({
        action: (fn: (...args: any[]) => any) => fn,
      }),
    }),
  },
}))

const { deleteMessage } = await import(
  "../src/features/messages/actions/delete-message.action"
)

const createdAt = new Date("2026-01-01T00:00:00Z")

describe("deleteMessage", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAssertModeratable.mockReset()
    mockQueueWorkspaceRealtimeEvent.mockResolvedValue(undefined)
    mockConversationFindByOrFail.mockResolvedValue({
      id: "conv-1",
      workspaceId: "ws-1",
    })
  })

  test("broadcasts messageDeleted with the deleted message ids", async () => {
    mockFindById.mockResolvedValue({
      id: "msg-1",
      conversationId: "conv-1",
      createdAt,
      sourceId: null,
      contactInboxId: null,
    })
    mockDeleteById.mockResolvedValue([{ id: "msg-1" }])

    await deleteMessage({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      parsedInput: { id: "msg-1", createdAt },
    })

    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageDeleted",
      data: { messageIds: ["msg-1"] },
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
  })

  test("a message the review guard refuses is neither deleted nor announced nor queued", async () => {
    const refusal = new Error("review message")
    mockAssertModeratable.mockImplementation(() => {
      throw refusal
    })
    mockFindById.mockResolvedValue({
      id: "msg-1",
      conversationId: "conv-1",
      createdAt,
      messageType: "incoming",
      sourceId: "source-1",
      contactInboxId: "ci-1",
    })

    await expect(
      deleteMessage({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        parsedInput: { id: "msg-1", createdAt },
      }),
    ).rejects.toBe(refusal)

    expect(mockAssertModeratable).toHaveBeenCalledWith({
      conversation: { id: "conv-1", workspaceId: "ws-1" },
      message: expect.objectContaining({ id: "msg-1" }),
      operation: "delete",
    })
    expect(mockDeleteById).not.toHaveBeenCalled()
    expect(mockDeleteBySourceId).not.toHaveBeenCalled()
    expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
    expect(mockChatQueueAdd).not.toHaveBeenCalled()
  })

  test("queues a channel deletion job when the message has a sourceId", async () => {
    mockFindById.mockResolvedValue({
      id: "msg-1",
      conversationId: "conv-1",
      createdAt,
      sourceId: "source-1",
      contactInboxId: "ci-1",
    })
    mockDeleteBySourceId.mockResolvedValue([{ id: "msg-1" }, { id: "msg-2" }])
    mockContactInboxFindByIdForWorkspace.mockResolvedValue({ id: "ci-1" })

    await deleteMessage({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      parsedInput: { id: "msg-1", createdAt },
    })

    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageDeleted",
      data: { messageIds: ["msg-1", "msg-2"] },
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
    expect(mockChatQueueAdd).toHaveBeenCalledWith(
      "deleteChannelMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          message: { id: "msg-1", createdAt },
        }),
      }),
    )
  })

  test("throws when the message does not belong to the conversation", async () => {
    mockFindById.mockResolvedValue({
      id: "msg-1",
      conversationId: "conv-other",
      createdAt,
      sourceId: null,
      contactInboxId: null,
    })

    await expect(
      deleteMessage({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        parsedInput: { id: "msg-1", createdAt },
      }),
    ).rejects.toThrow("Comment not found")

    expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })
})
