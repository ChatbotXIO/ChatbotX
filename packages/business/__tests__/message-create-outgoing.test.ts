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
const mockQueueMessageCreatedEvent = vi.fn()
const mockQueueWorkspaceRealtimeEvent = vi.fn()
const mockUpdateSendError = vi.fn()
const mockHardDeleteById = vi.fn()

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
  uploader: { copyObject: mockCopyObject, getPresignedDownload: vi.fn() },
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

const { createOutgoing } = await import("../src/message/create-outgoing")

const conversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
}

const contactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  contactId: "contact-1",
}

describe("messageService.createOutgoing", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveTenantSettings.mockResolvedValue({
      storageUrl: "https://storage.example.com",
    })
    mockMarkAgentReplied.mockResolvedValue(undefined)
    mockUpdateTracking.mockResolvedValue(null)
    mockRepositoryCreate.mockImplementation((input) =>
      Promise.resolve({
        id: "msg-1",
        ...input,
        sourceId: null,
        updatedAt: input.createdAt,
      }),
    )
    mockCreateMessageRepository.mockResolvedValue({
      create: mockRepositoryCreate,
      createWithAttachments: vi.fn(),
      updateSendError: mockUpdateSendError,
      hardDeleteById: mockHardDeleteById,
      findById: mockFindMessageById,
    })
    mockFindMessageById.mockResolvedValue({
      id: "comment-1",
      conversationId: "post-conv",
    })
    mockFindConversation.mockResolvedValue({
      id: "post-conv",
      sourceId: "123_456",
    })
    mockUpdateSendError.mockResolvedValue({ id: "msg-1" })
    mockChatQueueAdd.mockResolvedValue(undefined)
    mockQueueMessageCreatedEvent.mockResolvedValue(undefined)
    mockQueueWorkspaceRealtimeEvent.mockResolvedValue(undefined)
  })

  test("uses one shared timestamp for the message and conversation agent-replied fields", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: { text: "hello", clientId: "client-1" },
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    const messageInput = mockRepositoryCreate.mock.calls[0]?.[0] as {
      createdAt: Date
    }
    expect(mockMarkAgentReplied).toHaveBeenCalledWith({
      id: conversation.id,
      workspaceId: conversation.workspaceId,
      at: messageInput.createdAt,
    })
  })

  test("updates contact inbox lastMessageAt from the created message timestamp", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: { text: "hello" },
      sendFrom: "api",
    })

    const messageInput = mockRepositoryCreate.mock.calls[0]?.[0] as {
      createdAt: Date
    }
    expect(mockUpdateTracking).toHaveBeenCalledWith({
      contactInboxId: "ci-1",
      contactId: "contact-1",
      workspaceId: "ws-1",
      data: {
        firstInteractionAt: messageInput.createdAt,
        lastMessageAt: messageInput.createdAt,
      },
    })
  })

  test("broadcasts a created message directly instead of queueing it", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: { text: "hello", clientId: "client-1" },
      sendFrom: "api",
    })

    expect(mockQueueMessageCreatedEvent).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({
        clientId: "client-1",
        id: "msg-1",
      }),
      expect.objectContaining({ id: "conv-1" }),
    )
  })

  test("passes server-side buttons to the channel send with the button template on the row", async () => {
    const button = {
      id: "button-1",
      label: "Select Date",
      buttonType: "url" as const,
      url: "https://app.test/booking/picker?token=t",
    }
    const contentAttributes = {
      type: "template",
      payload: { templateType: "button", buttons: [button] },
    }

    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: {
        text: "Choose an appointment time",
        contentAttributes,
        quickReplies: [button],
      },
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        senderType: "user",
        contentAttributes: { ...contentAttributes, sentFromInbox: true },
      }),
    )
    expect(mockChatQueueAdd).toHaveBeenCalledWith(
      "sendChannelMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          quickReplies: [button],
          sendFrom: "inbox",
        }),
      }),
    )
  })

  test("stamps an Inbox message true and an API one false, so only a row with no stamp is older than the marker", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: { text: "from the inbox" },
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: { text: "from the api" },
      sendFrom: "api",
    })

    const [inboxRow, apiRow] = mockRepositoryCreate.mock.calls.map(
      ([row]) => row as { contentAttributes: unknown },
    )
    expect(inboxRow?.contentAttributes).toEqual({ sentFromInbox: true })
    expect(apiRow?.contentAttributes).toEqual({ sentFromInbox: false })
    const sendFroms = mockChatQueueAdd.mock.calls
      .filter(([name]) => name === "sendChannelMessage")
      .map(([, job]) => (job as { data: { sendFrom?: string } }).data.sendFrom)
    expect(sendFroms).toEqual(["inbox", "api"])
  })

  test("sends no buttons for a plain text message", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: { text: "hello" },
      sendFrom: "api",
    })

    expect(
      mockChatQueueAdd.mock.calls[0]?.[1].data.quickReplies,
    ).toBeUndefined()
  })

  test("uses attempts=1 for manual Threads comment replies", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: { ...contactInbox, channel: "threads" } as never,
      input: {
        text: "hello",
        replyToMessageId: "parent-1",
        replyToMessageCreatedAt: new Date("2026-08-12T00:00:00Z"),
      },
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    expect(mockChatQueueAdd).toHaveBeenNthCalledWith(
      1,
      "sendChannelMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          message: expect.objectContaining({ type: "comment" }),
        }),
      }),
      { attempts: 1 },
    )
  })

  test("keeps default queue options for non-Threads manual comment replies", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: { ...contactInbox, channel: "messenger" } as never,
      input: {
        text: "hello",
        replyToMessageId: "parent-1",
        replyToMessageCreatedAt: new Date("2026-08-12T00:00:00Z"),
      },
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    expect(mockChatQueueAdd).toHaveBeenNthCalledWith(
      1,
      "sendChannelMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          message: expect.objectContaining({ type: "comment" }),
        }),
      }),
    )
    expect(mockChatQueueAdd.mock.calls[0]).toHaveLength(2)
  })
})

describe("messageService.createOutgoing enqueue failure", () => {
  const input = { text: "hello", clientId: "client-1" }

  test("a failed channel enqueue leaves a sendError on the row and tells every tab, then still throws", async () => {
    const failure = new Error("redis down")
    mockChatQueueAdd.mockRejectedValueOnce(failure)

    await expect(
      createOutgoing({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        input,
        user: { id: "user-1" } as never,
        sendFrom: "inbox",
      }),
    ).rejects.toBe(failure)

    expect(mockUpdateSendError).toHaveBeenCalledWith(
      "msg-1",
      "Could not queue the message for delivery",
      "ws-1",
      expect.any(Date),
    )
    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageFailed",
      data: {
        messageId: "msg-1",
        clientId: "client-1",
        error: "Could not queue the message for delivery",
      },
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
  })

  test("a failed channel enqueue of an API message removes the row instead, then still throws", async () => {
    const failure = new Error("redis down")
    mockChatQueueAdd.mockRejectedValueOnce(failure)
    mockHardDeleteById.mockResolvedValueOnce([{ id: "msg-1" }])

    await expect(
      createOutgoing({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        input,
        sendFrom: "api",
      }),
    ).rejects.toBe(failure)

    expect(mockUpdateSendError).not.toHaveBeenCalled()
    expect(mockHardDeleteById).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "msg-1",
        workspaceId: "ws-1",
        conversationId: expect.any(String),
        createdAt: expect.any(Date),
      }),
    )
    expect(mockQueueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "messageRemoved",
      data: { messageIds: ["msg-1"] },
      route: { assignedTeamIds: [], assignedUserIds: [] },
    })
  })

  test("bookkeeping that fails never replaces the enqueue error", async () => {
    const failure = new Error("redis down")
    mockChatQueueAdd.mockRejectedValueOnce(failure)
    mockUpdateSendError.mockRejectedValueOnce(new Error("db down"))

    await expect(
      createOutgoing({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        input,
        user: { id: "user-1" } as never,
        sendFrom: "inbox",
      }),
    ).rejects.toBe(failure)
  })

  test("a successful enqueue records nothing", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input,
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    expect(mockUpdateSendError).not.toHaveBeenCalled()
    expect(mockQueueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })

  test("a failure of only the automation job does not mark the message failed", async () => {
    mockChatQueueAdd
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("automation queue down"))

    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input,
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    expect(mockUpdateSendError).not.toHaveBeenCalled()
  })
})

describe("messageService.createOutgoing private reply target", () => {
  test("keeps the replied-to comment's createdAt on the row so the reply can be resent", async () => {
    mockFindOrCreate.mockResolvedValue({ id: "dm-conv", workspaceId: "ws-1" })
    const commentCreatedAt = new Date("2026-07-01T10:00:00.000Z")

    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: {
        text: "hi",
        replyToMessageId: "comment-1",
        replyToMessageCreatedAt: commentCreatedAt,
        isPrivateReply: true,
      },
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    const created = mockRepositoryCreate.mock.calls[0]?.[0] as {
      contentAttributes: Record<string, unknown>
    }
    expect(created.contentAttributes).toEqual({
      isPrivateReply: true,
      replyToMessageCreatedAt: "2026-07-01T10:00:00.000Z",
      sentFromInbox: true,
    })
  })

  test("a public comment reply stores no reply target", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: {
        text: "hi",
        replyToMessageId: "comment-1",
        replyToMessageCreatedAt: new Date("2026-07-01T10:00:00.000Z"),
      },
      user: { id: "user-1" } as never,
      sendFrom: "api",
    })

    const created = mockRepositoryCreate.mock.calls[0]?.[0] as {
      contentAttributes: Record<string, unknown> | null
    }
    expect(created.contentAttributes).toEqual({ sentFromInbox: false })
  })
})

describe("messageService.createOutgoing with a flow", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("queues the flow when it belongs to the conversation's workspace", async () => {
    mockFlowExists.mockResolvedValue(true)

    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: { flowId: "flow-1" } as never,
      sendFrom: "api",
    })

    expect(mockFlowExists).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "flow-1",
    })
    expect(mockIntegrationQueueAdd).toHaveBeenCalledOnce()
  })

  test("records the inbox user who sent the flow on the job", async () => {
    mockFlowExists.mockResolvedValue(true)

    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: { flowId: "flow-1" } as never,
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      expect.objectContaining({
        data: expect.objectContaining({
          sendFrom: "inbox",
          sentByUserId: "user-1",
        }),
      }),
    )
  })

  test("leaves the sender off the job when no user is attached (token API)", async () => {
    mockFlowExists.mockResolvedValue(true)

    await createOutgoing({
      conversation: conversation as never,
      contactInbox: contactInbox as never,
      input: { flowId: "flow-1" } as never,
      sendFrom: "api",
    })

    const [, job] = mockIntegrationQueueAdd.mock.calls[0] as [
      string,
      { data: Record<string, unknown> },
    ]
    expect(job.data.sentByUserId).toBeUndefined()
  })

  test("rejects a flow of another workspace with 404 and queues nothing", async () => {
    mockFlowExists.mockResolvedValue(false)

    await expect(
      createOutgoing({
        conversation: conversation as never,
        contactInbox: contactInbox as never,
        input: { flowId: "foreign-flow" } as never,
        sendFrom: "api",
      }),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })

    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
  })
})

describe("messageService.createOutgoing with products", () => {
  const products = {
    display: "products" as const,
    header: "Picks",
    body: "Look",
    sections: [{ productIds: ["1", "2"] }],
  }
  const productMessage = {
    display: "products" as const,
    header: "Picks",
    body: "Look",
    sections: [{ items: [{ productId: "1" }, { productId: "2" }] }],
  }
  const prepared = {
    message: productMessage,
    missing: [],
    text: "Look",
    contentAttributes: { type: "product_message", payload: productMessage },
  }
  const whatsappContactInbox = { ...contactInbox, channel: "whatsapp" }

  const send = (
    input: Record<string, unknown> = {},
    user: { id: string } | undefined = { id: "user-1" },
  ) =>
    createOutgoing({
      conversation: conversation as never,
      contactInbox: whatsappContactInbox as never,
      input: { products, ...input } as never,
      user: user as never,
      sendFrom: "inbox",
    })

  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveTenantSettings.mockResolvedValue({
      storageUrl: "https://storage.example.com",
    })
    mockMarkAgentReplied.mockResolvedValue(undefined)
    mockUpdateTracking.mockResolvedValue(null)
    mockRepositoryCreate.mockImplementation((input) =>
      Promise.resolve({
        id: "msg-1",
        ...input,
        sourceId: null,
        updatedAt: input.createdAt,
      }),
    )
    mockCreateMessageRepository.mockResolvedValue({
      create: mockRepositoryCreate,
      createWithAttachments: vi.fn(),
    })
    mockChatQueueAdd.mockResolvedValue(undefined)
    mockQueueMessageCreatedEvent.mockResolvedValue(undefined)
    mockPrepareProductMessage.mockResolvedValue(prepared)
  })

  const expectNothingCreated = () => {
    expect(mockRepositoryCreate).not.toHaveBeenCalled()
    expect(mockQueueMessageCreatedEvent).not.toHaveBeenCalled()
    expect(mockChatQueueAdd).not.toHaveBeenCalled()
  }

  test("stores the prepared message, publishes it and queues the channel send", async () => {
    await send({ clientId: "client-1" })

    expect(mockPrepareProductMessage).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "whatsapp",
      content: products,
      onMissing: "reject",
    })
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Look",
        contentType: "text",
        contentAttributes: {
          ...prepared.contentAttributes,
          sentFromInbox: true,
        },
      }),
    )
    expect(mockQueueMessageCreatedEvent).toHaveBeenCalledTimes(1)
    expect(mockChatQueueAdd).toHaveBeenCalledWith(
      "sendChannelMessage",
      expect.objectContaining({
        data: expect.objectContaining({ sendFrom: "inbox" }),
      }),
    )
  })

  test("does not run outbound keyword automations on the product text", async () => {
    await send()

    const queued = mockChatQueueAdd.mock.calls.map(([name]) => name)
    expect(queued).toEqual(["sendChannelMessage"])
  })

  test("keeps the routing-bypass flag next to the product entity", async () => {
    await send({ bypassThreadControlLock: true })

    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAttributes: {
          ...prepared.contentAttributes,
          metadata: { bypassThreadControlLock: true },
          sentFromInbox: true,
        },
      }),
    )
  })

  test.each([
    ["channelUnsupported", ["channelUnsupported"]],
    ["catalogNotConnected", ["catalogNotConnected"]],
    ["noProductsSendable", ["noProductsSendable"]],
    ["productsNotSendable", ["productsNotSendable", ["7", "8"]]],
  ] as const)("a %s message is refused with its reason and nothing is created", async (reason, args) => {
    const { ProductMessageUnresolvableError } = await import("../src/errors")
    mockPrepareProductMessage.mockRejectedValue(
      new ProductMessageUnresolvableError(
        ...(args as ConstructorParameters<
          typeof ProductMessageUnresolvableError
        >),
      ),
    )

    await expect(send()).rejects.toMatchObject({
      code: "productMessageUnresolvable",
      httpStatusCode: 422,
      reason,
    })
    expectNothingCreated()
  })

  test("a message that breaks the channel's rules is refused and nothing is created", async () => {
    const { validationException } = await import("../src/errors")
    mockPrepareProductMessage.mockRejectedValue(
      validationException("products", "Invalid product message", {
        issues: "header: sendProductsFieldRequired",
      }),
    )

    await expect(send()).rejects.toMatchObject({
      code: "validation",
      httpStatusCode: 422,
    })
    expectNothingCreated()
  })

  test.each([
    ["a comment reply", { replyToMessageId: "parent-1" }],
    ["a private reply", { isPrivateReply: true }],
  ])("refuses products as %s before resolving anything or creating a conversation", async (_name, extra) => {
    await expect(send(extra)).rejects.toMatchObject({
      code: "validation",
      httpStatusCode: 422,
      field: "products",
    })
    expect(mockPrepareProductMessage).not.toHaveBeenCalled()
    expect(mockFindOrCreate).not.toHaveBeenCalled()
    expectNothingCreated()
  })

  test("a plain text send never touches the product service", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: whatsappContactInbox as never,
      input: { text: "hello" },
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    expect(mockPrepareProductMessage).not.toHaveBeenCalled()
    expect(mockChatQueueAdd.mock.calls.map(([name]) => name)).toContain(
      "checkOutboundAutomatedResponse",
    )
  })

  const automationJobText = () =>
    mockChatQueueAdd.mock.calls.find(
      ([name]) => name === "checkOutboundAutomatedResponse",
    )?.[1].data.message.text

  test("keyword rules see automationText, while the stored message keeps its own text", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: whatsappContactInbox as never,
      input: { text: "Xin chao", automationText: "Hello" },
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    expect(automationJobText()).toBe("Hello")
    expect(mockRepositoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Xin chao" }),
    )
  })

  test("without automationText the rules see the message text, as before", async () => {
    await createOutgoing({
      conversation: conversation as never,
      contactInbox: whatsappContactInbox as never,
      input: { text: "Hello" },
      user: { id: "user-1" } as never,
      sendFrom: "inbox",
    })

    expect(automationJobText()).toBe("Hello")
  })
})

describe("messageService.createOutgoing image limits per channel", () => {
  const imageFile = (id: string) => ({
    id,
    name: `${id}.png`,
    path: `public/space/ws-1/media-library/${id}.png`,
    mimeType: "image/png",
    size: 10,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveTenantSettings.mockResolvedValue({
      storageUrl: "https://storage.example.com",
    })
    mockCreateMessageRepository.mockResolvedValue({
      create: mockRepositoryCreate,
      createWithAttachments: vi.fn(async (input) => ({
        id: "msg-1",
        ...input,
        attachments: [],
      })),
    })
    mockChatQueueAdd.mockResolvedValue(undefined)
    mockFindMediaFilesByIds.mockImplementation(({ ids }: { ids: string[] }) =>
      Promise.resolve([...ids].reverse().map(imageFile)),
    )
    mockFindOrCreate.mockResolvedValue({ id: "dm-conv", workspaceId: "ws-1" })
  })

  const send = (channel: string, input: Record<string, unknown>) =>
    createOutgoing({
      conversation: conversation as never,
      contactInbox: { ...contactInbox, channel } as never,
      input: input as never,
      sendFrom: "api",
    })

  test("refuses images on a threads conversation", async () => {
    await expect(
      send("threads", { text: "hi", mediaFileIds: ["f1"] }),
    ).rejects.toMatchObject({
      code: "imagesNotSupportedOnChannel",
      data: { reason: "imagesNotSupported", channel: "threads", max: 0 },
    })
    expect(mockChatQueueAdd).not.toHaveBeenCalled()
  })

  test("refuses images on an instagram comment reply", async () => {
    await expect(
      send("instagram", {
        text: "hi",
        mediaFileIds: ["f1"],
        replyToMessageId: "parent-1",
      }),
    ).rejects.toMatchObject({ code: "imagesNotSupportedOnChannel" })
  })

  test("refuses a second image on a messenger comment reply", async () => {
    await expect(
      send("messenger", {
        text: "hi",
        mediaFileIds: ["f1", "f2"],
        replyToMessageId: "parent-1",
      }),
    ).rejects.toMatchObject({
      code: "imagesNotSupportedOnChannel",
      data: { reason: "tooManyImages", max: 1 },
    })
  })

  test("sends images on an instagram private reply, which lands in the DMs", async () => {
    await expect(
      send("instagram", {
        text: "hi",
        mediaFileIds: ["f1"],
        replyToMessageId: "parent-1",
        isPrivateReply: true,
      }),
    ).resolves.toMatchObject({ id: "msg-1" })
  })

  test("sends several images on a messenger private reply", async () => {
    await expect(
      send("messenger", {
        text: "hi",
        mediaFileIds: ["f1", "f2", "f3"],
        replyToMessageId: "parent-1",
        isPrivateReply: true,
      }),
    ).resolves.toMatchObject({ id: "msg-1" })
  })

  test("refuses images on a tiktok private reply", async () => {
    await expect(
      send("tiktok", {
        text: "hi",
        mediaFileIds: ["f1"],
        replyToMessageId: "parent-1",
        isPrivateReply: true,
      }),
    ).rejects.toMatchObject({ code: "imagesNotSupportedOnChannel" })
  })

  test("loads every media file in one query and keeps the caller's order", async () => {
    await send("messenger", { text: "hi", mediaFileIds: ["f1", "f2", "f3"] })

    expect(mockFindMediaFilesByIds).toHaveBeenCalledTimes(1)
    expect(mockCopyObject.mock.calls.map((call) => call[0])).toEqual([
      "public/space/ws-1/media-library/f1.png",
      "public/space/ws-1/media-library/f2.png",
      "public/space/ws-1/media-library/f3.png",
    ])
  })

  test("fails when one media file is missing", async () => {
    mockFindMediaFilesByIds.mockResolvedValue([imageFile("f1")])

    await expect(
      send("messenger", { text: "hi", mediaFileIds: ["f1", "f2"] }),
    ).rejects.toThrow("Media library file not found")
  })

  test("sends images in a messenger message thread", async () => {
    await expect(
      send("messenger", { text: "hi", mediaFileIds: ["f1", "f2"] }),
    ).resolves.toMatchObject({ id: "msg-1" })
    expect(mockChatQueueAdd).toHaveBeenCalled()
  })
})
