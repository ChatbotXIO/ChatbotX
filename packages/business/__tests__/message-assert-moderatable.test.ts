// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockFindForConversationSource = vi.fn()

vi.mock("../src/review/service", () => ({
  reviewService: { findForConversationSource: mockFindForConversationSource },
}))

const { messageService } = await import("../src/message/service")

const REVIEW = { sourceId: "review:11640681410281472", workspaceId: "ws-1" }
const REVIEW_KEY = "1234567890_9876543210"
const rejection = expect.objectContaining({
  code: "reviewMessageNotModeratable",
  httpStatusCode: 422,
})

describe("messageService.assertModeratable", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindForConversationSource.mockResolvedValue({
      providerReviewKey: REVIEW_KEY,
    })
  })

  test("refuses the review message itself", async () => {
    await expect(
      messageService.assertModeratable({
        conversation: REVIEW,
        message: { messageType: "incoming", sourceId: REVIEW_KEY },
        operation: "delete",
      }),
    ).rejects.toEqual(rejection)
  })

  test("allows a comment under the review, after reading the review", async () => {
    await expect(
      messageService.assertModeratable({
        conversation: REVIEW,
        message: { messageType: "incoming", sourceId: "comment-1" },
        operation: "delete",
      }),
    ).resolves.toBeUndefined()
    expect(mockFindForConversationSource).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      sourceId: REVIEW.sourceId,
    })
  })

  test("refuses to edit any incoming message of a review conversation, without reading the review", async () => {
    await expect(
      messageService.assertModeratable({
        conversation: REVIEW,
        message: { messageType: "incoming", sourceId: "comment-1" },
        operation: "edit",
      }),
    ).rejects.toEqual(rejection)
    expect(mockFindForConversationSource).not.toHaveBeenCalled()
  })

  test("refuses what it cannot tell from the review message when the review row is gone", async () => {
    mockFindForConversationSource.mockResolvedValue(null)

    await expect(
      messageService.assertModeratable({
        conversation: REVIEW,
        message: { messageType: "incoming", sourceId: "comment-1" },
        operation: "delete",
      }),
    ).rejects.toEqual(rejection)
  })

  test.each([
    ["an incoming comment of a post thread", "123_456", "incoming", "delete"],
    ["an incoming message of a direct conversation", null, "incoming", "edit"],
    ["our own reply of a post thread", "123_456", "outgoing", "changeState"],
  ] as const)("allows %s without reading any review", async (_name, sourceId, messageType, operation) => {
    await expect(
      messageService.assertModeratable({
        conversation: { sourceId, workspaceId: "ws-1" },
        message: { messageType, sourceId: "x" },
        operation,
      }),
    ).resolves.toBeUndefined()
    expect(mockFindForConversationSource).not.toHaveBeenCalled()
  })
})
