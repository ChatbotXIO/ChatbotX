// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockMarkAgentReplied = vi.fn()
const mockUpdateTracking = vi.fn()
const mockRepositoryCreate = vi.fn()
const mockChatQueueAdd = vi.fn()
const mockIntegrationQueueAdd = vi.fn()
const mockFlowExists = vi.fn()
const mockFindForAgent = vi.fn()
const mockWorkspaceFind = vi.fn()
const mockEmit = vi.fn()
const mockLoggerError = vi.fn()
const mockRecordReply = vi.fn()
const mockQueueMessageCreatedEvent = vi.fn()
const mockFindMessageById = vi.fn()
const mockFindConversation = vi.fn()
const mockFindWithInbox = vi.fn()
const mockFindMediaByIds = vi.fn()
const mockCreateWithAttachments = vi.fn()

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: async () => ({
    create: mockRepositoryCreate,
    createWithAttachments: mockCreateWithAttachments,
    findById: mockFindMessageById,
  }),
  flowRepository: { existsInWorkspace: mockFlowExists },
  mediaLibraryFileRepository: {
    findByPath: vi.fn(),
    findById: vi.fn(),
    findByIds: mockFindMediaByIds,
  },
  reviewRepository: { findWithInbox: mockFindWithInbox },
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  guessFileTypeFromMimeType: vi.fn(() => "image"),
  pathJoin: (...parts: string[]) => parts.join("/"),
  uploader: { copyObject: vi.fn(), getPresignedDownload: vi.fn() },
  uploadMultipleFiles: vi.fn(async () => []),
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()
  return { ...actual, createId: () => "generated-id" }
})

vi.mock("@chatbotx.io/event-bus", () => ({ emit: mockEmit }))

vi.mock("@chatbotx.io/worker-config", () => ({
  ChatJobAction: {
    sendChannelMessage: "sendChannelMessage",
    checkOutboundAutomatedResponse: "checkOutboundAutomatedResponse",
  },
  chatQueue: { add: mockChatQueueAdd },
  IntegrationJobAction: { sendFlow: "sendFlow" },
  integrationQueue: { add: mockIntegrationQueueAdd },
}))

vi.mock("../src/logger", () => ({
  logger: { error: mockLoggerError, warn: vi.fn(), info: vi.fn() },
}))

vi.mock("../src/conversation-participant/service", () => ({
  conversationParticipantService: { recordReply: mockRecordReply },
}))

vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { updateTracking: mockUpdateTracking },
}))

vi.mock("../src/conversation/service", () => ({
  conversationService: {
    markAgentReplied: mockMarkAgentReplied,
    findOrCreate: vi.fn(),
    findBy: mockFindConversation,
  },
}))

vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: mockWorkspaceFind },
}))

vi.mock("../src/working-hours/service", () => ({
  workingHoursService: {
    findForAgent: mockFindForAgent,
    findDateOverridesFor: vi.fn(async () => new Map()),
  },
}))

vi.mock("../src/product-message/service", () => ({
  productMessageService: { prepareOutgoing: vi.fn() },
}))

vi.mock("../src/platform/settings", () => ({
  resolveTenantSettings: async () => ({ storageUrl: "https://s.example.com" }),
}))

vi.mock("../src/platform/realtime-broadcast", () => ({
  publishToWorkspaceParty: vi.fn(),
  queueMessageCreatedEvent: mockQueueMessageCreatedEvent,
}))

vi.mock("../src/utils", () => ({
  getPublicFileUrl: (path: string, base: string) => `${base}/${path}`,
}))

const { createOutgoing } = await import("../src/message/create-outgoing")
const { conversationService } = await import("../src/conversation/service")

const REVIEW_SOURCE = "review:11640681410281472"
const conversationOf = (sourceId: string | null) => ({
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "c-1",
  sourceId,
})
const contactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  contactId: "c-1",
  channel: "messenger",
}
const user = { id: "user-1" }
const parentCreatedAt = new Date("2026-12-01T10:00:00.000Z")
const liveComment = {
  id: "comment-1",
  conversationId: "conv-1",
  type: "comment",
  deletedAt: null,
}

const liveReview = {
  id: "11640681410281472",
  inboxId: "inbox-1",
  deletedAt: null,
  inboxConnected: true,
}

const send = (sourceId: string | null, input: Record<string, unknown>) =>
  createOutgoing({
    conversation: conversationOf(sourceId) as never,
    contactInbox: contactInbox as never,
    input: input as never,
    user: user as never,
    sendFrom: "inbox",
  })

const replyTo = {
  text: "thanks",
  replyToMessageId: "comment-1",
  replyToMessageCreatedAt: parentCreatedAt,
}

const expectNothingHappened = () => {
  expect(mockRepositoryCreate).not.toHaveBeenCalled()
  expect(mockChatQueueAdd).not.toHaveBeenCalled()
  expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
}

describe("createOutgoing review guard", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockUpdateTracking.mockResolvedValue(null)
    mockRepositoryCreate.mockImplementation((input: { createdAt: Date }) =>
      Promise.resolve({ id: "msg-1", ...input, updatedAt: input.createdAt }),
    )
    mockChatQueueAdd.mockResolvedValue(undefined)
    mockMarkAgentReplied.mockResolvedValue(null)
    mockFindForAgent.mockResolvedValue(null)
    mockWorkspaceFind.mockResolvedValue({ id: "ws-1", timezone: "UTC" })
    mockFindMessageById.mockResolvedValue(liveComment)
    mockFindWithInbox.mockResolvedValue(liveReview)
  })

  test.each([
    ["a flow", { flowId: "flow-1" }],
    ["products", { products: { productIds: ["p-1"] }, ...replyTo }],
    ["a post share", { channelPost: { channelPostId: "cp-1" }, ...replyTo }],
    ["a private reply", { ...replyTo, isPrivateReply: true }],
    ["quick replies", { ...replyTo, quickReplies: [{ title: "x" }] }],
    ["caller attributes", { ...replyTo, contentAttributes: { a: 1 } }],
  ])("%s is refused with reviewActionNotSupported before any row exists", async (_name, input) => {
    mockFlowExists.mockResolvedValue(true)

    await expect(send(REVIEW_SOURCE, input)).rejects.toMatchObject({
      code: "reviewActionNotSupported",
      httpStatusCode: 422,
    })
    expectNothingHappened()
  })

  test.each([
    ["no target at all", { text: "hi" }],
    [
      "a target without its createdAt",
      { text: "hi", replyToMessageId: "comment-1" },
    ],
  ])("%s is refused with reviewReplyTargetRequired", async (_name, input) => {
    await expect(send(REVIEW_SOURCE, input)).rejects.toMatchObject({
      code: "reviewReplyTargetRequired",
      httpStatusCode: 422,
    })
    expectNothingHappened()
  })

  test.each([
    ["missing", null],
    ["of another conversation", { ...liveComment, conversationId: "conv-2" }],
    ["not a comment", { ...liveComment, type: "message" }],
    ["deleted", { ...liveComment, deletedAt: new Date() }],
  ])("a target that is %s is refused with reviewReplyTargetInvalid", async (_name, parent) => {
    mockFindMessageById.mockResolvedValue(parent)

    await expect(send(REVIEW_SOURCE, replyTo)).rejects.toMatchObject({
      code: "reviewReplyTargetInvalid",
      httpStatusCode: 422,
    })
    expectNothingHappened()
  })

  test("a reply to a live comment of the thread is sent, with no outbound automated response", async () => {
    await expect(send(REVIEW_SOURCE, replyTo)).resolves.toBeDefined()

    expect(mockRepositoryCreate).toHaveBeenCalledOnce()
    const jobTypes = mockChatQueueAdd.mock.calls.map(([type]) => type)
    expect(jobTypes).toEqual(["sendChannelMessage"])
  })

  test.each([
    ["missing", null, "deleted", 409],
    ["removed", { ...liveReview, deletedAt: new Date() }, "deleted", 409],
    [
      "on a disconnected inbox",
      { ...liveReview, inboxConnected: false },
      "inboxDisconnected",
      409,
    ],
  ])("a review that is %s is refused with reviewUnavailable and its reason", async (_name, review, reason, status) => {
    mockFindWithInbox.mockResolvedValue(review)

    await expect(send(REVIEW_SOURCE, replyTo)).rejects.toMatchObject({
      code: "reviewUnavailable",
      httpStatusCode: status,
      data: { reason },
    })
    expectNothingHappened()
  })

  test("a contact inbox of another inbox than the review's is refused with reviewInboxMismatch", async () => {
    mockFindWithInbox.mockResolvedValue({ ...liveReview, inboxId: "inbox-2" })

    await expect(send(REVIEW_SOURCE, replyTo)).rejects.toMatchObject({
      code: "reviewInboxMismatch",
      httpStatusCode: 422,
    })
    expectNothingHappened()
  })

  test("the review is read within the workspace by the id in the conversation source", async () => {
    await send(REVIEW_SOURCE, replyTo)

    expect(mockFindWithInbox).toHaveBeenCalledWith({
      id: "11640681410281472",
      workspaceId: "ws-1",
    })
  })

  describe("attachments of a reply to a review", () => {
    const mediaFile = (id: string, mimeType: string) => ({
      id,
      mimeType,
      name: id,
      path: `files/${id}`,
      size: 1,
    })

    test("one image is sent", async () => {
      mockFindMediaByIds.mockResolvedValue([mediaFile("42", "image/png")])
      mockCreateWithAttachments.mockImplementation(
        (input: { createdAt: Date }) =>
          Promise.resolve({
            id: "msg-1",
            ...input,
            updatedAt: input.createdAt,
          }),
      )

      await expect(
        send(REVIEW_SOURCE, { ...replyTo, mediaFileId: "42" }),
      ).resolves.toBeDefined()
      expect(mockCreateWithAttachments).toHaveBeenCalledOnce()
    })

    test.each([
      ["a pdf", [mediaFile("42", "application/pdf")]],
      ["audio", [mediaFile("42", "audio/mpeg")]],
      ["an svg, which is sent as a file", [mediaFile("42", "image/svg+xml")]],
      [
        "two images",
        [mediaFile("42", "image/png"), mediaFile("43", "image/png")],
      ],
    ])("%s from the media library is refused with a 422 before any row exists", async (_name, files) => {
      mockFindMediaByIds.mockResolvedValue(files)

      await expect(
        send(REVIEW_SOURCE, {
          ...replyTo,
          mediaFileIds: files.map((file) => file.id),
        }),
      ).rejects.toMatchObject({ code: "validation", httpStatusCode: 422 })
      expectNothingHappened()
    })

    test("a device file that is not an image is refused the same way", async () => {
      await expect(
        send(REVIEW_SOURCE, {
          ...replyTo,
          files: [{ name: "a.pdf", type: "application/pdf", size: 1 }],
        }),
      ).rejects.toMatchObject({ code: "validation", httpStatusCode: 422 })
      expectNothingHappened()
    })

    test("a missing library file is refused as not found, by the one lookup", async () => {
      mockFindMediaByIds.mockResolvedValue([])

      await expect(
        send(REVIEW_SOURCE, { ...replyTo, mediaFileId: "42" }),
      ).rejects.toThrow("Media library file not found")
      expect(mockFindMediaByIds).toHaveBeenCalledTimes(1)
      expectNothingHappened()
    })
  })

  test("an ordinary comment reply is untouched: no parent read, automated response still checked", async () => {
    await expect(send("123_456", replyTo)).resolves.toBeDefined()

    expect(mockFindMessageById).not.toHaveBeenCalled()
    expect(mockFindWithInbox).not.toHaveBeenCalled()
    const jobTypes = mockChatQueueAdd.mock.calls.map(([type]) => type)
    expect(jobTypes).toEqual([
      "sendChannelMessage",
      "checkOutboundAutomatedResponse",
    ])
  })

  test("a private reply from a DM to a comment of a review thread is refused", async () => {
    mockFindConversation.mockResolvedValue({
      id: "conv-9",
      sourceId: REVIEW_SOURCE,
    })

    await expect(
      send(null, { ...replyTo, isPrivateReply: true }),
    ).rejects.toMatchObject({ code: "reviewActionNotSupported" })
    expectNothingHappened()
  })

  test("a private reply to a post comment is not affected by the review guard", async () => {
    mockFindConversation.mockResolvedValue({
      id: "conv-9",
      sourceId: "123_456",
    })
    vi.mocked(conversationService.findOrCreate).mockResolvedValue(
      conversationOf(null) as never,
    )

    await expect(
      send(null, { ...replyTo, isPrivateReply: true }),
    ).resolves.toBeDefined()
    expect(mockRepositoryCreate).toHaveBeenCalled()
  })
})
