import { beforeEach, describe, expect, test, vi } from "vitest"

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
  successStatus?: number
}

type CapturedProcedure = {
  route: RouteConfig
  handler?: (...args: any[]) => any
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: (...args: any[]) => any) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  const workspaceTokenAuthAPI = {
    route: vi.fn((config: RouteConfig) => makeProcedure(config)),
  }

  return {
    workspaceTokenAuthAPIForScope: vi.fn(
      (_scope: string) => workspaceTokenAuthAPI,
    ),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const conversationService = {
  findByOrFail: vi.fn(),
  resolveContactInboxForConversation: vi.fn(),
}
const messageService = {
  assertManualSendWindowOpen: vi.fn().mockResolvedValue(undefined),
  findByIdWithUrls: vi.fn(),
  createOutgoing: vi.fn(),
  createAttachmentUpload: vi.fn(),
  resendOutgoing: vi.fn(),
}
const resolveTemplateParams = vi.fn()
// The translation field is covered in `translation/`; here it is a pass-through.
vi.mock("@/features/translation/lib/message-translations", () => ({
  withMessageTranslations: (_workspaceId: string, messages: { id: string }[]) =>
    Promise.resolve(messages.map((m) => ({ ...m, translation: null }))),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationMemberScope: {
    resolve: vi.fn(),
    allows: () => true,
    where: () => undefined,
  },
  conversationService,
  messageService,
  resolveTemplateParams,
}))

vi.mock("@chatbotx.io/business/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/business/errors")>()),
  notFoundException: (message: string) => new Error(message),
}))

const listMessages = vi.fn()
vi.mock("@/features/messages/queries", () => ({ listMessages }))

const requestCallPermission = vi.fn()
vi.mock(
  "@/features/integration-whatsapp/calling/lib/request-call-permission",
  () => ({
    ENGLISH_CALL_PERMISSION_MESSAGES: { notFound: "nf" },
    requestWhatsappCallPermission: requestCallPermission,
  }),
)

const sendTemplate = vi.fn()
vi.mock("@/features/messages/lib/send-whatsapp-template", () => ({
  sendWhatsappTemplateToConversation: sendTemplate,
}))

const editMessage = vi.fn()
vi.mock("@/features/messages/actions/edit-message.action", () => ({
  editMessage,
}))

const deleteMessage = vi.fn()
vi.mock("@/features/messages/actions/delete-message.action", () => ({
  deleteMessage,
}))

const changeMessageAttributes = vi.fn()
vi.mock("@/features/messages/actions/change-message-attributes.action", () => ({
  changeMessageAttributes,
}))

const getWhatsappFlowResponseView = vi.fn()
vi.mock("@/features/messages/lib/get-whatsapp-flow-response", () => ({
  getWhatsappFlowResponseView,
}))

vi.mock("@/lib/workspace-quota", () => ({
  assertWorkspaceNotBlocked: vi.fn(),
}))

await import("@/features/messages/api/public")

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

const scopeArgAtImport = workspaceTokenAuthAPIForScope.mock.calls[0]?.[0]
const context = { workspace: { id: "ws-1", ownerId: "owner-1" } }

beforeEach(() => {
  vi.clearAllMocks()
})

test("registers the messages public router under the inbox scope", () => {
  expect(scopeArgAtImport).toBe("inbox")
})

describe("GET /v1/conversations/{conversationId}/messages", () => {
  const procedure = findProcedure(
    "GET",
    "/v1/conversations/{conversationId}/messages",
  )

  test("validates the conversation exists, then delegates to listMessages", async () => {
    conversationService.findByOrFail.mockResolvedValueOnce({ id: "conv-1" })
    listMessages.mockResolvedValueOnce({
      data: [],
      nextCursor: null,
      prevCursor: null,
    })

    const result = await procedure.handler?.({
      context,
      input: { conversationId: "conv-1", perPage: 20 },
    })

    expect(conversationService.findByOrFail).toHaveBeenCalledWith({
      where: { id: "conv-1", workspaceId: "ws-1" },
    })
    expect(listMessages).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        conversationId: "conv-1",
        perPage: 20,
        cursor: undefined,
      },
      { includeTranslation: true },
    )
    expect(result).toEqual({ data: [], nextCursor: null, prevCursor: null })
  })

  test("propagates the 404 when the conversation does not exist", async () => {
    conversationService.findByOrFail.mockRejectedValueOnce(
      new Error("Conversation not found"),
    )

    await expect(
      procedure.handler?.({
        context,
        input: { conversationId: "conv-missing", perPage: 20 },
      }),
    ).rejects.toThrow("Conversation not found")
    expect(listMessages).not.toHaveBeenCalled()
  })
})

describe("GET /v1/conversations/{conversationId}/messages/{messageId}", () => {
  const procedure = findProcedure(
    "GET",
    "/v1/conversations/{conversationId}/messages/{messageId}",
  )

  test("delegates to messageService.findByIdWithUrls", async () => {
    const createdAt = new Date("2026-01-01T00:00:00Z")
    messageService.findByIdWithUrls.mockResolvedValueOnce({
      id: "msg-1",
      conversationId: "conv-1",
    })

    const result = await procedure.handler?.({
      context,
      input: { conversationId: "conv-1", messageId: "msg-1", createdAt },
    })

    expect(messageService.findByIdWithUrls).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "msg-1",
      createdAt,
      conversationId: "conv-1",
    })
    expect(result).toEqual({
      id: "msg-1",
      conversationId: "conv-1",
      translation: null,
    })
  })

  test("404s when the conversation has no such message, even if a twin exists in another conversation", async () => {
    const createdAt = new Date("2026-01-01T00:00:00Z")
    // The lookup is filtered by conversationId, so the twin is never returned.
    messageService.findByIdWithUrls.mockRejectedValueOnce(
      new Error("Message not found"),
    )

    await expect(
      procedure.handler?.({
        context,
        input: { conversationId: "conv-1", messageId: "msg-1", createdAt },
      }),
    ).rejects.toThrow("Message not found")
  })
})

describe("GET /v1/conversations/{conversationId}/messages/{messageId}/flow-response", () => {
  const procedure = findProcedure(
    "GET",
    "/v1/conversations/{conversationId}/messages/{messageId}/flow-response",
  )

  test("labels the response through the shared lib, scoped to the token's workspace", async () => {
    const createdAt = new Date("2026-10-01T00:00:00Z")
    const view = {
      fields: [{ key: "name", label: "Name", kind: "text", value: "An" }],
      labelSource: "whatsappFlow",
    }
    getWhatsappFlowResponseView.mockResolvedValueOnce(view)

    const result = await procedure.handler?.({
      context,
      input: { conversationId: "conv-1", messageId: "msg-1", createdAt },
    })

    expect(getWhatsappFlowResponseView).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageId: "msg-1",
      createdAt,
    })
    expect(result).toBe(view)
  })
})

describe("POST /v1/conversations/{conversationId}/messages", () => {
  const procedure = findProcedure(
    "POST",
    "/v1/conversations/{conversationId}/messages",
  )

  test("sends without a user — a workspace token has no user", async () => {
    conversationService.findByOrFail.mockResolvedValueOnce({
      id: "conv-1",
      contactId: "contact-1",
    })
    conversationService.resolveContactInboxForConversation.mockResolvedValueOnce(
      { id: "contact-inbox-1" },
    )
    messageService.createOutgoing.mockResolvedValueOnce({ id: "msg-1" })

    const input = { conversationId: "conv-1", text: "hello" }
    const result = await procedure.handler?.({ context, input })

    expect(
      conversationService.resolveContactInboxForConversation,
    ).toHaveBeenCalledWith({
      conversation: { id: "conv-1", contactId: "contact-1" },
      workspaceId: "ws-1",
      inboxId: undefined,
    })
    expect(messageService.createOutgoing).toHaveBeenCalledWith({
      conversation: { id: "conv-1", contactId: "contact-1" },
      contactInbox: { id: "contact-inbox-1" },
      input,
      sendFrom: "api",
    })
    expect(messageService.createOutgoing.mock.calls[0][0]).not.toHaveProperty(
      "user",
    )
    expect(result).toEqual({ id: "msg-1" })
  })

  test("hands a product message to createOutgoing unchanged, on the requested inbox", async () => {
    conversationService.findByOrFail.mockResolvedValueOnce({
      id: "conv-1",
      contactId: "contact-1",
    })
    conversationService.resolveContactInboxForConversation.mockResolvedValueOnce(
      { id: "contact-inbox-1" },
    )
    messageService.createOutgoing.mockResolvedValueOnce({ id: "msg-1" })

    const input = {
      conversationId: "conv-1",
      inboxId: "inbox-1",
      products: {
        display: "products",
        body: "Look",
        sections: [{ productIds: ["1", "2"] }],
      },
    }
    await procedure.handler?.({ context, input })

    expect(
      conversationService.resolveContactInboxForConversation,
    ).toHaveBeenCalledWith(expect.objectContaining({ inboxId: "inbox-1" }))
    expect(messageService.createOutgoing).toHaveBeenCalledWith(
      expect.objectContaining({ input }),
    )
  })

  test("lets an unsendable product message surface as the service's error", async () => {
    conversationService.findByOrFail.mockResolvedValueOnce({
      id: "conv-1",
      contactId: "contact-1",
    })
    conversationService.resolveContactInboxForConversation.mockResolvedValueOnce(
      { id: "contact-inbox-1" },
    )
    const error = Object.assign(new Error("Product message cannot be sent"), {
      code: "productMessageUnresolvable",
      httpStatusCode: 422,
      data: { reason: "channelUnsupported" },
    })
    messageService.createOutgoing.mockRejectedValueOnce(error)

    await expect(
      procedure.handler?.({
        context,
        input: {
          conversationId: "conv-1",
          products: { display: "products", sections: [{ productIds: ["1"] }] },
        },
      }),
    ).rejects.toBe(error)
  })
})

describe("PUT /v1/conversations/{conversationId}/messages/{messageId}", () => {
  const procedure = findProcedure(
    "PUT",
    "/v1/conversations/{conversationId}/messages/{messageId}",
  )

  test("delegates to editMessage", async () => {
    editMessage.mockResolvedValueOnce({ success: true })

    const createdAt = new Date("2026-01-01T00:00:00Z")
    const result = await procedure.handler?.({
      context,
      input: {
        conversationId: "conv-1",
        messageId: "msg-1",
        createdAt,
        newText: "edited",
      },
    })

    expect(editMessage).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      parsedInput: {
        conversationId: "conv-1",
        messageId: "msg-1",
        createdAt,
        newText: "edited",
      },
    })
    expect(result).toEqual({ success: true })
  })
})

describe("DELETE /v1/conversations/{conversationId}/messages/{messageId}", () => {
  const procedure = findProcedure(
    "DELETE",
    "/v1/conversations/{conversationId}/messages/{messageId}",
  )

  test("delegates to deleteMessage with the id field it expects", async () => {
    // The route's input is `messageIdWithCreatedAtParam` — the handler maps
    // its `messageId` field onto the `id` field `deleteMessage` expects.
    const createdAt = new Date("2026-01-01T00:00:00Z")

    await procedure.handler?.({
      context,
      input: { conversationId: "conv-1", messageId: "msg-1", createdAt },
    })

    expect(deleteMessage).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      parsedInput: { id: "msg-1", createdAt },
    })
  })
})

describe("POST /v1/conversations/{conversationId}/messages/{messageId}/resend", () => {
  const procedure = findProcedure(
    "POST",
    "/v1/conversations/{conversationId}/messages/{messageId}/resend",
  )

  test("is a 202 under the Messages tag", () => {
    expect(procedure.route.successStatus).toBe(202)
    expect(procedure.route.tags).toContain("Messages")
  })

  test("delegates to messageService.resendOutgoing with the id field it expects and returns its result", async () => {
    const createdAt = new Date("2026-01-01T00:00:00Z")
    messageService.resendOutgoing.mockResolvedValueOnce({
      id: "msg-1",
      queued: true,
    })

    const result = await procedure.handler?.({
      context,
      input: { conversationId: "conv-1", messageId: "msg-1", createdAt },
    })

    expect(messageService.resendOutgoing).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageId: "msg-1",
      createdAt,
      sendFrom: "api",
    })
    expect(result).toEqual({ id: "msg-1", queued: true })
  })

  test("checks the caller may see the conversation first, and resends nothing when it may not", async () => {
    conversationService.findByOrFail.mockRejectedValueOnce(
      new Error("Conversation not found"),
    )

    await expect(
      procedure.handler?.({
        context,
        input: {
          conversationId: "conv-1",
          messageId: "msg-1",
          createdAt: new Date("2026-01-01T00:00:00Z"),
        },
      }),
    ).rejects.toThrow("Conversation not found")

    expect(messageService.resendOutgoing).not.toHaveBeenCalled()
  })
})

describe("POST /v1/conversations/{conversationId}/messages/{messageId}/attributes", () => {
  const procedure = findProcedure(
    "POST",
    "/v1/conversations/{conversationId}/messages/{messageId}/attributes",
  )

  test("delegates to changeMessageAttributes", async () => {
    const createdAt = new Date("2026-01-01T00:00:00Z")

    await procedure.handler?.({
      context,
      input: {
        conversationId: "conv-1",
        messageId: "msg-1",
        createdAt,
        liked: true,
      },
    })

    expect(changeMessageAttributes).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      parsedInput: {
        conversationId: "conv-1",
        messageId: "msg-1",
        createdAt,
        liked: true,
      },
    })
  })
})

describe("POST /v1/conversations/{conversationId}/whatsapp-template", () => {
  const procedure = findProcedure(
    "POST",
    "/v1/conversations/{conversationId}/whatsapp-template",
  )

  test("queues the template for a conversation of the token's workspace", async () => {
    sendTemplate.mockResolvedValue(undefined)

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        conversationId: "9",
        templateId: "5",
        templateData: { params: [] },
        inboxId: "3",
      },
    })

    expect(sendTemplate).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      conversationId: "9",
      request: { templateId: "5", templateData: { params: [] }, inboxId: "3" },
      // An API send is not an agent reply: no human-sent analytics event.
      sender: { initiatedBy: "api" },
      sendFrom: "api",
    })
  })

  test("attributes the template to the mobile member who sent it", async () => {
    sendTemplate.mockResolvedValue(undefined)

    await procedure.handler?.({
      context: {
        workspace: { id: "workspace-1" },
        member: { permissions: {} },
        user: { id: "user-1" },
      },
      input: {
        conversationId: "9",
        templateId: "5",
        templateData: { params: [] },
      },
    })

    expect(sendTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        sender: { initiatedBy: "user", adminId: "user-1" },
        sendFrom: "api",
      }),
    )
  })

  test("answers 202 because delivery is asynchronous", () => {
    expect(procedure.route.successStatus).toBe(202)
  })

  test("builds templateData from flat templateParams", async () => {
    const nested = { body: [{ type: "text", text: "Ada" }] }
    resolveTemplateParams.mockResolvedValueOnce(nested)
    sendTemplate.mockResolvedValue(undefined)

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        conversationId: "9",
        templateId: "5",
        templateParams: { "body.1": "Ada" },
      },
    })

    expect(resolveTemplateParams).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      channel: "whatsapp",
      templateId: "5",
      values: { "body.1": "Ada" },
      field: "templateParams",
    })
    expect(sendTemplate).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      conversationId: "9",
      request: { templateId: "5", templateData: nested },
      sender: { initiatedBy: "api" },
      sendFrom: "api",
    })
  })

  test("a template outside the workspace is not queued", async () => {
    resolveTemplateParams.mockRejectedValueOnce(
      Object.assign(new Error("Template not found"), { code: "notFound" }),
    )

    await expect(
      procedure.handler?.({
        context: { workspace: { id: "workspace-1" } },
        input: {
          conversationId: "9",
          templateId: "x",
          templateParams: { "body.1": "Ada" },
        },
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(sendTemplate).not.toHaveBeenCalled()
  })
})

describe("POST /v1/conversations/{conversationId}/whatsapp-call-permission", () => {
  const procedure = findProcedure(
    "POST",
    "/v1/conversations/{conversationId}/whatsapp-call-permission",
  )

  test("sends the request for a conversation of the workspace, with no agent", async () => {
    conversationService.findByOrFail.mockResolvedValue({ id: "9" })
    requestCallPermission.mockResolvedValue(undefined)

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { conversationId: "9", text: "May we call you?", inboxId: "3" },
    })

    expect(conversationService.findByOrFail).toHaveBeenCalledWith({
      where: { id: "9", workspaceId: "workspace-1" },
    })
    expect(requestCallPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        text: "May we call you?",
        inboxId: "3",
      }),
    )
    expect(requestCallPermission.mock.calls[0]?.[0].user).toBeUndefined()
    expect(result).toEqual({ queued: true })
  })

  test("attributes the request to the mobile member who sent it", async () => {
    conversationService.findByOrFail.mockResolvedValue({ id: "9" })
    requestCallPermission.mockResolvedValue(undefined)

    await procedure.handler?.({
      context: {
        workspace: { id: "workspace-1" },
        member: { permissions: {} },
        user: { id: "user-1" },
      },
      input: { conversationId: "9", text: "May we call you?" },
    })

    expect(requestCallPermission).toHaveBeenCalledWith(
      expect.objectContaining({ user: { id: "user-1" }, sendFrom: "api" }),
    )
  })
})

describe("POST /v1/messages/attachment-uploads", () => {
  const procedure = findProcedure("POST", "/v1/messages/attachment-uploads")
  const input = { fileName: "a.pdf", mimeType: "application/pdf", size: 10 }
  const created = {
    uploadId: "1",
    uploadUrl: "https://s3.test/put",
    contentType: "application/pdf",
    expiresAt: "2026-01-01T00:00:00.000Z",
    maxBytes: 52_428_800,
  }

  test("is a 201 POST, which a read-only token cannot call", () => {
    expect(procedure.route.successStatus).toBe(201)
  })

  test("a workspace token uploads with no owner", async () => {
    messageService.createAttachmentUpload.mockResolvedValueOnce(created)

    await expect(procedure.handler?.({ context, input })).resolves.toEqual(
      created,
    )

    expect(messageService.createAttachmentUpload).toHaveBeenCalledWith({
      ...input,
      workspaceId: "ws-1",
      userId: null,
    })
  })

  test("a member uploads as themselves, the same owner rule as sending", async () => {
    messageService.createAttachmentUpload.mockResolvedValueOnce(created)

    await procedure.handler?.({
      context: { ...context, member: { id: "m-1" }, user: { id: "user-9" } },
      input,
    })

    expect(messageService.createAttachmentUpload).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", userId: "user-9" }),
    )
  })
})
