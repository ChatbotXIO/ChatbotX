import { beforeEach, describe, expect, test, vi } from "vitest"

const mockMergeContentAttributesBySourceId = vi.fn()
const mockIdentifyInbox = vi.fn()
const mockResolveExistingContactInbox = vi.fn()
const mockRecordFollowsBusiness = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  contactInboxService: { recordFollowsBusiness: mockRecordFollowsBusiness },
}))

vi.mock("../src/integration/handlers/received-message", () => ({
  resolveExistingContactInbox: mockResolveExistingContactInbox,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: vi.fn().mockResolvedValue({
    mergeContentAttributesBySourceId: mockMergeContentAttributesBySourceId,
  }),
}))

vi.mock("../src/services/integrations", () => ({
  integrationService: {
    identifyInboxAndIntegrationAuthFromIdentifier: mockIdentifyInbox,
  },
}))

const { receiveTiktokHighIntentComment, TiktokHighIntentCommentPendingError } =
  await import("../src/integration/handlers/tiktok-high-intent-comment")
const { TIKTOK_HIGH_INTENT_ATTRIBUTE } = await import(
  "../src/integration/handlers/tiktok-high-intent-attribute"
)

const COMMENT_ID = "7247303576418566913"
const WORKSPACE_ID = "workspace-1"

const payload = {
  integrationType: "tiktok",
  integrationIdentifier: "open-1",
  commentId: COMMENT_ID,
  commentText: "how much is this?",
  uniqueIdentifier: "+ABc1D2/E0fGhijkl",
  isFollower: true,
  commentedAt: 1_687_394_416,
}

describe("receiveTiktokHighIntentComment", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockIdentifyInbox.mockResolvedValue({
      inbox: { id: "inbox-1", workspaceId: WORKSPACE_ID },
    })
    mockResolveExistingContactInbox.mockResolvedValue({
      row: { id: "contact-inbox-1", followsBusiness: null },
    })
  })

  test("merges the flag onto the ingested comment, keyed by source id", async () => {
    mockMergeContentAttributesBySourceId.mockResolvedValue({
      id: "message-1",
      contentAttributes: { postId: "video-1" },
    })

    await receiveTiktokHighIntentComment(payload)

    expect(mockMergeContentAttributesBySourceId).toHaveBeenCalledWith(
      COMMENT_ID,
      WORKSPACE_ID,
      {
        [TIKTOK_HIGH_INTENT_ATTRIBUTE]: {
          at: expect.any(String),
          isFollower: true,
          commentedAt: 1_687_394_416,
        },
      },
    )
  })

  // One jsonb key only: `postId` on the same row backs `{{last_post_id}}`, and a
  // read-modify-write here would be racing the comment ingest that writes it.
  test("writes exactly one attribute key", async () => {
    mockMergeContentAttributesBySourceId.mockResolvedValue({
      id: "message-1",
      contentAttributes: {},
    })

    await receiveTiktokHighIntentComment(payload)

    const [, , overlay] = mockMergeContentAttributesBySourceId.mock.calls[0]
    expect(Object.keys(overlay)).toEqual([TIKTOK_HIGH_INTENT_ATTRIBUTE])
  })

  // The two webhooks ride independent subscriptions, so the classifier can beat
  // the comment. Throwing is what makes BullMQ retry until they converge.
  test("throws the pending error when the comment is not ingested yet", async () => {
    mockMergeContentAttributesBySourceId.mockResolvedValue(null)

    await expect(
      receiveTiktokHighIntentComment(payload),
    ).rejects.toBeInstanceOf(TiktokHighIntentCommentPendingError)
  })

  test("is idempotent — a redelivered event merges the same key again", async () => {
    mockMergeContentAttributesBySourceId.mockResolvedValue({
      id: "message-1",
      contentAttributes: { tiktokHighIntent: { at: "2026-01-01T00:00:00Z" } },
    })

    await receiveTiktokHighIntentComment(payload)
    await receiveTiktokHighIntentComment(payload)

    expect(mockMergeContentAttributesBySourceId).toHaveBeenCalledTimes(2)
  })

  describe("the commenter's follow state", () => {
    beforeEach(() => {
      mockMergeContentAttributesBySourceId.mockResolvedValue({
        id: "message-1",
        contentAttributes: {},
      })
    })

    test("is stored on the commenter's contact once the comment exists", async () => {
      await receiveTiktokHighIntentComment(payload)

      expect(mockResolveExistingContactInbox).toHaveBeenCalledWith({
        inbox: { id: "inbox-1", workspaceId: WORKSPACE_ID },
        incomingContact: { sourceId: "+ABc1D2/E0fGhijkl" },
      })
      expect(mockRecordFollowsBusiness).toHaveBeenCalledWith({
        contactInboxId: "contact-inbox-1",
        inboxId: "inbox-1",
        followsBusiness: true,
        observedAt: new Date(1_687_394_416 * 1000),
        known: { id: "contact-inbox-1", followsBusiness: null },
      })
    })

    test("the millisecond time of the comment orders the flag when the job carries it", async () => {
      await receiveTiktokHighIntentComment({
        ...payload,
        commentedAtMs: 1_687_394_416_900,
      })

      expect(mockRecordFollowsBusiness).toHaveBeenCalledWith(
        expect.objectContaining({
          observedAt: new Date(1_687_394_416_900),
        }),
      )
    })

    test("is not stored while the comment is still missing: the retry does it", async () => {
      mockMergeContentAttributesBySourceId.mockResolvedValue(null)

      await expect(
        receiveTiktokHighIntentComment(payload),
      ).rejects.toBeInstanceOf(TiktokHighIntentCommentPendingError)
      expect(mockRecordFollowsBusiness).not.toHaveBeenCalled()
    })

    test("hands the loaded row to the writer, which alone decides whether an equal value may be skipped", async () => {
      const row = {
        id: "contact-inbox-1",
        followsBusiness: true,
        followsBusinessObservedAt: new Date(1_687_394_000_000),
      }
      mockResolveExistingContactInbox.mockResolvedValue({ row })

      await receiveTiktokHighIntentComment(payload)

      expect(mockRecordFollowsBusiness).toHaveBeenCalledWith(
        expect.objectContaining({ known: row }),
      )
    })

    test.each([
      ["a payload that does not say", { isFollower: undefined }],
      ["a payload without the commenter id", { uniqueIdentifier: undefined }],
    ])("writes nothing for %s", async (_name, override) => {
      await receiveTiktokHighIntentComment({ ...payload, ...override })

      expect(mockRecordFollowsBusiness).not.toHaveBeenCalled()
    })

    test("a false flag is stored as false, not skipped", async () => {
      await receiveTiktokHighIntentComment({ ...payload, isFollower: false })

      expect(mockRecordFollowsBusiness).toHaveBeenCalledWith(
        expect.objectContaining({ followsBusiness: false }),
      )
    })
  })
})
