// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockMarkAgentReplied = vi.fn()
const mockUpdateTracking = vi.fn()
const mockRepositoryCreate = vi.fn()
const mockCreateMessageRepository = vi.fn()
const mockChatQueueAdd = vi.fn()
const mockResolveTenantSettings = vi.fn()
const mockIntegrationQueueAdd = vi.fn()
const mockFlowExists = vi.fn()
const mockFindOrCreate = vi.fn()
const mockFindConversation = vi.fn()
const mockFindMessageById = vi.fn()
const mockPrepareProductMessage = vi.fn()
const mockFindMediaFilesByIds = vi.fn()
const mockCopyObject = vi.fn()
const mockDeleteObject = vi.fn()
const mockQueueMessageCreatedEvent = vi.fn()
const mockQueueWorkspaceRealtimeEvent = vi.fn()
const mockResolveUploads = vi.fn()
const mockCopyUploads = vi.fn()
const mockClaimUploads = vi.fn()
const mockDeleteTemporary = vi.fn()

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: mockCreateMessageRepository,
  flowRepository: { existsInWorkspace: mockFlowExists },
  mediaLibraryFileRepository: {
    findByPath: vi.fn(),
    findById: vi.fn(),
    findByIds: mockFindMediaFilesByIds,
  },
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  guessFileTypeFromMimeType: vi.fn(() => "image"),
  pathJoin: (...parts: string[]) => parts.join("/"),
  uploader: {
    copyObject: mockCopyObject,
    deleteObject: mockDeleteObject,
    getPresignedDownload: vi.fn(),
  },
  uploadMultipleFiles: vi.fn(async () => []),
}))

vi.mock("@chatbotx.io/realtime-protocol", () => ({
  RealtimeEventType: {
    messageCreated: "messageCreated",
    messageFailed: "messageFailed",
    messageRemoved: "messageRemoved",
  },
  routeForConversation: vi.fn(() => ({
    assignedTeamIds: [],
    assignedUserIds: [],
  })),
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()
  return { ...actual, createId: () => "generated-id" }
})

vi.mock("@chatbotx.io/worker-config", () => ({
  ChatJobAction: {
    sendChannelMessage: "sendChannelMessage",
    checkOutboundAutomatedResponse: "checkOutboundAutomatedResponse",
  },
  chatQueue: { add: mockChatQueueAdd },
  IntegrationJobAction: { sendFlow: "sendFlow" },
  integrationQueue: { add: mockIntegrationQueueAdd },
}))

vi.mock("../src/conversation-participant/service", () => ({
  conversationParticipantService: { recordReply: vi.fn() },
}))

vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { updateTracking: mockUpdateTracking },
}))

vi.mock("../src/conversation/service", () => ({
  conversationService: {
    markAgentReplied: mockMarkAgentReplied,
    findOrCreate: mockFindOrCreate,
    findBy: mockFindConversation,
  },
}))

vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: vi.fn() },
}))

vi.mock("../src/working-hours/service", () => ({
  workingHoursService: { findForAgent: vi.fn() },
}))

vi.mock("@chatbotx.io/event-bus", () => ({ emit: vi.fn() }))

vi.mock("../src/product-message/service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/product-message/service")>()
  return {
    ...actual,
    productMessageService: { prepareOutgoing: mockPrepareProductMessage },
  }
})

vi.mock("../src/platform/settings", () => ({
  resolveTenantSettings: mockResolveTenantSettings,
}))

vi.mock("../src/platform/realtime-broadcast", () => ({
  queueMessageCreatedEvent: mockQueueMessageCreatedEvent,
  queueWorkspaceRealtimeEvent: mockQueueWorkspaceRealtimeEvent,
}))

vi.mock("../src/utils", () => ({
  getPublicFileUrl: (path: string, base: string) => `${base}/${path}`,
}))

vi.mock("../src/message/attachment-upload", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/message/attachment-upload")>()
  return {
    ...actual,
    resolveAttachmentUploads: mockResolveUploads,
    copyAttachmentUploadsToFinalPlace: mockCopyUploads,
    claimAttachmentUploads: mockClaimUploads,
    deleteTemporaryAttachmentObjects: mockDeleteTemporary,
  }
})

const { createOutgoing } = await import("../src/message/create-outgoing")

const conversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
}
const contactInbox = { id: "ci-1", inboxId: "inbox-1", contactId: "contact-1" }

const upload = (id: string, overrides: Record<string, unknown> = {}) => ({
  uploadId: id,
  name: `${id}.png`,
  mimeType: "image/png",
  size: 1000,
  fileType: "image",
  width: 10,
  height: 20,
  originPath: `public/space/ws-1/media-library/messages/${id}`,
  finalPath: `public/space/ws-1/media-library/messages/${id}`,
  temporaryPath: `tmp/message-attachments/ws-1/user-1/${id}`,
  etag: '"e"',
  ...overrides,
})

const libraryFile = (id: string) => ({
  id,
  name: `${id}.pdf`,
  path: `public/space/ws-1/media-library/${id}.pdf`,
  mimeType: "application/pdf",
  size: 10,
})

describe("messageService.createOutgoing with attachments", () => {
  const createWithAttachments = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveTenantSettings.mockResolvedValue({
      storageUrl: "https://storage.example.com",
    })
    createWithAttachments.mockImplementation(async (input) => ({
      id: "msg-1",
      ...input,
      attachments: [],
    }))
    mockCreateMessageRepository.mockResolvedValue({
      create: mockRepositoryCreate,
      createWithAttachments,
      findById: mockFindMessageById,
    })
    mockRepositoryCreate.mockImplementation((input) =>
      Promise.resolve({ id: "msg-1", ...input, sourceId: null }),
    )
    mockChatQueueAdd.mockResolvedValue(undefined)
    mockQueueMessageCreatedEvent.mockResolvedValue(undefined)
    mockUpdateTracking.mockResolvedValue(null)
    mockFindMediaFilesByIds.mockImplementation(({ ids }: { ids: string[] }) =>
      Promise.resolve(ids.map(libraryFile)),
    )
    mockResolveUploads.mockImplementation(
      async ({ uploadIds }: { uploadIds: string[] }) =>
        uploadIds.map((id) => upload(id)),
    )
    mockCopyUploads.mockResolvedValue(undefined)
    mockClaimUploads.mockResolvedValue(undefined)
    mockDeleteTemporary.mockResolvedValue(undefined)
    mockDeleteObject.mockResolvedValue(undefined)
    mockFindOrCreate.mockResolvedValue({ id: "dm-conv", workspaceId: "ws-1" })
    mockFindMessageById.mockResolvedValue({
      id: "comment-1",
      conversationId: "post-conv",
    })
    mockFindConversation.mockResolvedValue({
      id: "post-conv",
      sourceId: "123_456",
    })
  })

  const send = (
    channel: string,
    input: Record<string, unknown>,
    user: { id: string } | null = { id: "user-1" },
  ) =>
    createOutgoing({
      conversation: conversation as never,
      contactInbox: { ...contactInbox, channel } as never,
      input: input as never,
      ...(user && { user: user as never }),
      sendFrom: "api",
    })

  test("sends uploads and library files in the caller's order, copying only the library ones into the conversation", async () => {
    await send("messenger", {
      text: "hi",
      attachments: [
        { uploadId: "u1" },
        { mediaFileId: "f1" },
        { uploadId: "u2" },
      ],
    })

    const [, attachments] = createWithAttachments.mock.calls[0] ?? []
    expect(attachments.map((file: { name: string }) => file.name)).toEqual([
      "u1.png",
      "f1.pdf",
      "u2.png",
    ])
    expect(attachments[0]).toMatchObject({
      originPath: "public/space/ws-1/media-library/messages/u1",
      width: 10,
      height: 20,
      workspaceId: "ws-1",
    })
    expect(mockCopyObject).toHaveBeenCalledTimes(1)
    expect(mockCopyObject).toHaveBeenCalledWith(
      "public/space/ws-1/media-library/f1.pdf",
      expect.stringContaining("public/space/ws-1/conversations/conv-1/"),
    )
  })

  test("an SVG from the File Manager goes out as a file, as its copy is stored", async () => {
    mockFindMediaFilesByIds.mockResolvedValue([
      { ...libraryFile("f1"), mimeType: "image/svg+xml", name: "logo.svg" },
    ])

    await send("messenger", { attachments: [{ mediaFileId: "f1" }] })

    const [, attachments] = createWithAttachments.mock.calls[0] ?? []
    expect(attachments[0]).toMatchObject({
      name: "logo.svg",
      fileType: "file",
      mimeType: "application/octet-stream",
    })
  })

  test("looks the uploads up for the sending member, or with no owner for a token", async () => {
    await send("messenger", { attachments: [{ uploadId: "u1" }] })
    await send("messenger", { attachments: [{ uploadId: "u1" }] }, null)

    expect(mockResolveUploads).toHaveBeenNthCalledWith(1, {
      workspaceId: "ws-1",
      userId: "user-1",
      uploadIds: ["u1"],
    })
    expect(mockResolveUploads).toHaveBeenNthCalledWith(2, {
      workspaceId: "ws-1",
      userId: null,
      uploadIds: ["u1"],
    })
  })

  test("copies, then claims, then creates the message, then deletes the temporary objects", async () => {
    const order: string[] = []
    mockCopyUploads.mockImplementation(async () => order.push("copy"))
    mockClaimUploads.mockImplementation(async () => order.push("claim"))
    createWithAttachments.mockImplementation((input) => {
      order.push("create")
      return Promise.resolve({ id: "msg-1", ...input, attachments: [] })
    })
    mockDeleteTemporary.mockImplementation(async () => order.push("delete"))

    await send("messenger", { attachments: [{ uploadId: "u1" }] })

    expect(order).toEqual(["copy", "claim", "create", "delete"])
  })

  test("a list of File Manager files only copies and claims no upload", async () => {
    await send("messenger", {
      attachments: [{ mediaFileId: "f1" }, { mediaFileId: "f2" }],
    })

    expect(mockCopyUploads).not.toHaveBeenCalled()
    expect(mockClaimUploads).not.toHaveBeenCalled()
    const [, attachments] = createWithAttachments.mock.calls[0] ?? []
    expect(attachments.map((file: { name: string }) => file.name)).toEqual([
      "f1.pdf",
      "f2.pdf",
    ])
    expect(mockCopyObject).toHaveBeenCalledTimes(2)
  })

  test("a failed copy claims nothing and creates nothing, so the send can be retried", async () => {
    mockCopyUploads.mockRejectedValue(new Error("S3 down"))

    await expect(
      send("messenger", { attachments: [{ uploadId: "u1" }] }),
    ).rejects.toThrow("S3 down")

    expect(mockClaimUploads).not.toHaveBeenCalled()
    expect(createWithAttachments).not.toHaveBeenCalled()
    expect(mockChatQueueAdd).not.toHaveBeenCalled()
  })

  const mixedSend = () =>
    send("messenger", {
      attachments: [{ uploadId: "u1" }, { mediaFileId: "f1" }],
    })
  const libraryCopyDestination = expect.stringContaining(
    "public/space/ws-1/conversations/conv-1/",
  )

  test("a failed upload copy deletes the File Manager copy this attempt made", async () => {
    mockCopyUploads.mockRejectedValue(new Error("S3 down"))

    await expect(mixedSend()).rejects.toThrow("S3 down")

    expect(mockDeleteObject).toHaveBeenCalledTimes(1)
    expect(mockDeleteObject).toHaveBeenCalledWith(libraryCopyDestination)
  })

  test("a refused or failed claim deletes the File Manager copy this attempt made", async () => {
    mockClaimUploads.mockRejectedValue(new Error("claim failed"))

    await expect(mixedSend()).rejects.toThrow("claim failed")

    expect(mockDeleteObject).toHaveBeenCalledWith(libraryCopyDestination)
    expect(createWithAttachments).not.toHaveBeenCalled()
  })

  test("a File Manager copy that fails deletes the copies that succeeded", async () => {
    mockCopyObject
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("copy failed"))

    await expect(
      send("messenger", {
        attachments: [{ mediaFileId: "f1" }, { mediaFileId: "f2" }],
      }),
    ).rejects.toThrow("copy failed")

    expect(mockDeleteObject).toHaveBeenCalledWith(libraryCopyDestination)
    expect(mockCopyUploads).not.toHaveBeenCalled()
  })

  test("a failed copy on the mediaFileIds send deletes every destination it tried", async () => {
    mockCopyObject
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("copy failed"))

    await expect(
      send("messenger", { mediaFileIds: ["f1", "f2"] }),
    ).rejects.toThrow("copy failed")

    const attempted = mockCopyObject.mock.calls.map((call) => call[1])
    expect(attempted).toHaveLength(2)
    expect(mockDeleteObject.mock.calls.map((call) => call[0]).sort()).toEqual(
      [...attempted].sort(),
    )
    expect(createWithAttachments).not.toHaveBeenCalled()
  })

  test("a File Manager copy that rejects after writing has its destination deleted", async () => {
    mockCopyObject
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("response lost"))

    await expect(
      send("messenger", {
        attachments: [{ mediaFileId: "f1" }, { mediaFileId: "f2" }],
      }),
    ).rejects.toThrow("response lost")

    const attempted = mockCopyObject.mock.calls.map((call) => call[1])
    expect(attempted).toHaveLength(2)
    expect(mockDeleteObject.mock.calls.map((call) => call[0]).sort()).toEqual(
      [...attempted].sort(),
    )
  })

  test("a failed cleanup never replaces the error that ended the send", async () => {
    mockCopyUploads.mockRejectedValue(new Error("S3 down"))
    mockDeleteObject.mockRejectedValue(new Error("delete failed"))

    await expect(mixedSend()).rejects.toThrow("S3 down")
  })

  test("a failure after the message was handed to the database keeps the File Manager copy", async () => {
    createWithAttachments.mockRejectedValue(new Error("db down"))

    await expect(mixedSend()).rejects.toThrow("db down")

    expect(mockDeleteObject).not.toHaveBeenCalled()
  })

  test("a claim lost to another send creates no message", async () => {
    mockClaimUploads.mockRejectedValue(
      Object.assign(new Error("used"), { code: "attachmentUploadInvalid" }),
    )

    await expect(
      send("messenger", { attachments: [{ uploadId: "u1" }] }),
    ).rejects.toMatchObject({ code: "attachmentUploadInvalid" })
    expect(createWithAttachments).not.toHaveBeenCalled()
    expect(mockDeleteTemporary).not.toHaveBeenCalled()
  })

  test("a failure after the claim never releases it and keeps the temporary objects", async () => {
    createWithAttachments.mockRejectedValue(new Error("db down"))

    await expect(
      send("messenger", { attachments: [{ uploadId: "u1" }] }),
    ).rejects.toThrow("db down")

    expect(mockClaimUploads).toHaveBeenCalledTimes(1)
    expect(mockDeleteTemporary).not.toHaveBeenCalled()
  })

  test("a file the channel cannot take is refused before anything is copied or claimed", async () => {
    mockResolveUploads.mockResolvedValue([upload("u1", { size: 1_000_001 })])

    await expect(
      send("zalo", { attachments: [{ uploadId: "u1" }] }),
    ).rejects.toMatchObject({
      httpStatusCode: 422,
      field: "attachments",
      message: expect.stringContaining("u1.png"),
    })

    expect(mockCopyUploads).not.toHaveBeenCalled()
    expect(mockClaimUploads).not.toHaveBeenCalled()
    expect(createWithAttachments).not.toHaveBeenCalled()
  })

  test("an image on a channel without images keeps the typed images error", async () => {
    await expect(
      send("threads", { attachments: [{ uploadId: "u1" }] }),
    ).rejects.toMatchObject({ code: "imagesNotSupportedOnChannel" })
    expect(mockClaimUploads).not.toHaveBeenCalled()
  })

  describe("private reply", () => {
    const reply = (input: Record<string, unknown>) =>
      send("messenger", {
        ...input,
        replyToMessageId: "parent-1",
        isPrivateReply: true,
      })

    test("text with an image is refused before anything is claimed", async () => {
      await expect(
        reply({ text: "hi", attachments: [{ uploadId: "u1" }] }),
      ).rejects.toMatchObject({ field: "attachments" })
      expect(mockClaimUploads).not.toHaveBeenCalled()
    })

    test("images with a file are refused", async () => {
      await expect(
        reply({ attachments: [{ uploadId: "u1" }, { mediaFileId: "f1" }] }),
      ).rejects.toMatchObject({ field: "attachments" })
    })

    test.each([
      ["images alone", [{ uploadId: "u1" }, { uploadId: "u2" }]],
      ["one file", [{ mediaFileId: "f1" }]],
    ])("%s passes", async (_name, attachments) => {
      await expect(reply({ attachments })).resolves.toMatchObject({
        id: "msg-1",
      })
    })

    test("text alone passes", async () => {
      await expect(reply({ text: "hi" })).resolves.toMatchObject({
        id: "msg-1",
      })
    })
  })

  describe("public comment reply", () => {
    test("takes one image and refuses two", async () => {
      await expect(
        send("messenger", {
          attachments: [{ uploadId: "u1" }],
          replyToMessageId: "parent-1",
        }),
      ).resolves.toMatchObject({ id: "msg-1" })
      await expect(
        send("messenger", {
          attachments: [{ uploadId: "u1" }, { uploadId: "u2" }],
          replyToMessageId: "parent-1",
        }),
      ).rejects.toMatchObject({ code: "imagesNotSupportedOnChannel" })
    })
  })

  describe("review reply", () => {
    const reviewConversation = { ...conversation, sourceId: "review:1" }

    test("carries one image only", async () => {
      mockFindConversation.mockResolvedValue({
        id: "review-conv",
        sourceId: "review:1",
      })
      const attempt = createOutgoing({
        conversation: reviewConversation as never,
        contactInbox: { ...contactInbox, channel: "messenger" } as never,
        input: {
          attachments: [{ uploadId: "u1" }, { uploadId: "u2" }],
          replyToMessageId: "comment-1",
          replyToMessageCreatedAt: new Date(),
        } as never,
        sendFrom: "api",
      })

      await expect(attempt).rejects.toBeTruthy()
      expect(mockClaimUploads).not.toHaveBeenCalled()
    })
  })
})
