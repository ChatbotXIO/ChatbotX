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
  errors?: Record<string, { status?: number }>
  inputSchema?: {
    safeParse: (value: unknown) => { success: boolean }
  }
  handler?: (...args: any[]) => any
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn((schema: CapturedProcedure["inputSchema"]) => {
        record.inputSchema = schema
        return chain
      }),
      output: vi.fn(() => chain),
      errors: vi.fn((errors: CapturedProcedure["errors"]) => {
        record.errors = errors
        return chain
      }),
      handler: vi.fn((fn: (...args: any[]) => any) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  const makeAPI = () => ({
    route: vi.fn((config: RouteConfig) => makeProcedure(config)),
  })

  return {
    workspaceTokenAuthAPIForScope: vi.fn((_scope: string) => makeAPI()),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const mocks = vi.hoisted(() => ({
  resolveIdByIdentifier: vi.fn(),
  resolveContactInboxForSend: vi.fn(),
  findByContactWithInboxes: vi.fn(),
  createOutgoing: vi.fn(),
  findByInboundKeyword: vi.fn(),
  findForContact: vi.fn(),
  listMessages: vi.fn(),
}))

// The translation field is covered in `translation/`; here it is a pass-through.
vi.mock("@/features/translation/lib/message-translations", () => ({
  withMessageTranslations: (_workspaceId: string, messages: { id: string }[]) =>
    Promise.resolve(messages.map((m) => ({ ...m, translation: null }))),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactService: { resolveIdByIdentifier: mocks.resolveIdByIdentifier },
  conversationService: {
    resolveContactInboxForSend: mocks.resolveContactInboxForSend,
    findByContactWithInboxes: mocks.findByContactWithInboxes,
  },
  messageService: {
    createOutgoing: mocks.createOutgoing,
    findForContact: mocks.findForContact,
    assertManualSendWindowOpen: vi.fn().mockResolvedValue(undefined),
  },
  automatedResponseService: {
    findByInboundKeyword: mocks.findByInboundKeyword,
  },
}))

vi.mock("@chatbotx.io/business/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/business/errors")>()),
  notFoundException: (message: string) => new Error(message),
}))

vi.mock("@/features/messages/queries", () => ({
  listMessages: mocks.listMessages,
}))

await import("@/features/contacts/api/public/messages")

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

const WORKSPACE_ID = "workspace-1"
const CONTACT_ID = "contact-1"

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveIdByIdentifier.mockResolvedValue(CONTACT_ID)
})

describe("POST /v1/contacts/{identifier}/messages", () => {
  const procedure = findProcedure("POST", "/v1/contacts/{identifier}/messages")

  test("resolves the contact inbox via resolveContactInboxForSend and sends", async () => {
    const conversation = { id: "conv-1" }
    const contactInbox = { id: "ci-1", inboxId: "inbox-1" }
    mocks.resolveContactInboxForSend.mockResolvedValueOnce({
      conversation,
      contactInbox,
    })

    await procedure.handler?.({
      context: { workspace: { id: WORKSPACE_ID } },
      input: { identifier: "id:1", text: "hello", inboxId: "inbox-1" },
    })

    expect(mocks.resolveContactInboxForSend).toHaveBeenCalledWith({
      contactId: CONTACT_ID,
      workspaceId: WORKSPACE_ID,
      inboxId: "inbox-1",
    })
    expect(mocks.createOutgoing).toHaveBeenCalledWith({
      conversation,
      contactInbox,
      input: { identifier: "id:1", text: "hello", inboxId: "inbox-1" },
      sendFrom: "api",
    })
  })

  test("hands a product message to createOutgoing unchanged", async () => {
    const conversation = { id: "conv-1" }
    const contactInbox = { id: "ci-1", inboxId: "inbox-1" }
    mocks.resolveContactInboxForSend.mockResolvedValueOnce({
      conversation,
      contactInbox,
    })
    const input = {
      identifier: "id:1",
      inboxId: "inbox-1",
      products: {
        display: "products",
        body: "Look",
        sections: [{ productIds: ["1", "2"] }],
      },
    }

    await procedure.handler?.({
      context: { workspace: { id: WORKSPACE_ID } },
      input,
    })

    expect(mocks.createOutgoing).toHaveBeenCalledWith({
      conversation,
      contactInbox,
      input,
      sendFrom: "api",
    })
  })

  test("lets an unsendable product message surface as the service's error", async () => {
    mocks.resolveContactInboxForSend.mockResolvedValueOnce({
      conversation: { id: "conv-1" },
      contactInbox: { id: "ci-1" },
    })
    const error = Object.assign(new Error("Product message cannot be sent"), {
      code: "productMessageUnresolvable",
      httpStatusCode: 422,
      data: { reason: "catalogNotConnected" },
    })
    mocks.createOutgoing.mockRejectedValueOnce(error)

    await expect(
      procedure.handler?.({
        context: { workspace: { id: WORKSPACE_ID } },
        input: {
          identifier: "id:1",
          products: { display: "products", sections: [{ productIds: ["1"] }] },
        },
      }),
    ).rejects.toBe(error)
  })

  test("propagates the 404 when the contact has no matching inbox", async () => {
    mocks.resolveContactInboxForSend.mockRejectedValueOnce(
      new Error("Conversation not found"),
    )

    await expect(
      procedure.handler?.({
        context: { workspace: { id: WORKSPACE_ID } },
        input: { identifier: "id:1", text: "hello" },
      }),
    ).rejects.toThrow("Conversation not found")

    expect(mocks.createOutgoing).not.toHaveBeenCalled()
  })
})

describe("GET /v1/contacts/{identifier}/messages", () => {
  const procedure = findProcedure("GET", "/v1/contacts/{identifier}/messages")

  test("lists messages for the contact's conversation", async () => {
    mocks.findByContactWithInboxes.mockResolvedValueOnce({ id: "conv-1" })
    mocks.listMessages.mockResolvedValueOnce({ data: [], pageCount: 1 })

    const result = await procedure.handler?.({
      context: { workspace: { id: WORKSPACE_ID } },
      input: { identifier: "id:1", perPage: 20 },
    })

    expect(mocks.listMessages).toHaveBeenCalledWith(
      {
        workspaceId: WORKSPACE_ID,
        conversationId: "conv-1",
        contactInboxId: undefined,
        perPage: 20,
        cursor: undefined,
      },
      { includeTranslation: true },
    )
    expect(result).toEqual({ data: [], pageCount: 1 })
  })

  test("forwards contactInboxId to narrow the list to one channel", async () => {
    mocks.findByContactWithInboxes.mockResolvedValueOnce({ id: "conv-1" })
    mocks.listMessages.mockResolvedValueOnce({ data: [], pageCount: 1 })

    await procedure.handler?.({
      context: { workspace: { id: WORKSPACE_ID } },
      input: { identifier: "id:1", perPage: 20, contactInboxId: "ci-9" },
    })

    expect(mocks.listMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        contactInboxId: "ci-9",
      }),
      { includeTranslation: true },
    )
  })

  test.each([
    [0, false],
    [1, true],
    [50, true],
    [51, false],
    [1.5, false],
  ])("perPage %s is accepted: %s", (perPage, accepted) => {
    expect(
      procedure.inputSchema?.safeParse({ identifier: "id:1", perPage }).success,
    ).toBe(accepted)
  })

  test("404s when the contact has no conversation", async () => {
    mocks.findByContactWithInboxes.mockResolvedValueOnce(undefined)

    await expect(
      procedure.handler?.({
        context: { workspace: { id: WORKSPACE_ID } },
        input: { identifier: "id:1", perPage: 20 },
      }),
    ).rejects.toThrow("Conversation not found")

    expect(mocks.listMessages).not.toHaveBeenCalled()
  })
})

describe("GET /v1/contacts/{identifier}/messages/{messageId}", () => {
  const procedure = findProcedure(
    "GET",
    "/v1/contacts/{identifier}/messages/{messageId}",
  )

  test("returns the message scoped to the contact's conversation", async () => {
    mocks.findByContactWithInboxes.mockResolvedValueOnce({ id: "conv-1" })
    mocks.findForContact.mockResolvedValueOnce({ id: "msg-1" })

    const result = await procedure.handler?.({
      context: { workspace: { id: WORKSPACE_ID } },
      input: { identifier: "id:1", messageId: "msg-1" },
    })

    expect(mocks.findForContact).toHaveBeenCalledWith({
      messageId: "msg-1",
      conversationId: "conv-1",
      workspaceId: WORKSPACE_ID,
    })
    expect(result).toEqual({ id: "msg-1", translation: null })
  })

  test("404s when the contact has no conversation", async () => {
    mocks.findByContactWithInboxes.mockResolvedValueOnce(undefined)

    await expect(
      procedure.handler?.({
        context: { workspace: { id: WORKSPACE_ID } },
        input: { identifier: "id:1", messageId: "msg-1" },
      }),
    ).rejects.toThrow("Conversation not found")
  })
})

describe("POST /v1/contacts/{identifier}/auto-replies", () => {
  const procedure = findProcedure(
    "POST",
    "/v1/contacts/{identifier}/auto-replies",
  )

  test("declares the voice refusal (an API auto-reply into a call)", () => {
    expect(procedure.errors).toMatchObject({
      VOICE_SEND_NOT_SUPPORTED: { status: 422 },
      SMS_OPT_IN_REQUIRED: { status: 422 },
    })
  })

  test("404s when no automated response matches the keyword", async () => {
    mocks.findByInboundKeyword.mockResolvedValueOnce(undefined)

    await expect(
      procedure.handler?.({
        context: { workspace: { id: WORKSPACE_ID } },
        input: { identifier: "id:1", keyword: "hello" },
      }),
    ).rejects.toThrow("No automated response found for this keyword")

    expect(mocks.resolveContactInboxForSend).not.toHaveBeenCalled()
  })

  test("404s when the contact has no matching inbox", async () => {
    mocks.findByInboundKeyword.mockResolvedValueOnce({
      flowId: null,
      text: "hi",
    })
    mocks.resolveContactInboxForSend.mockRejectedValueOnce(
      new Error("Conversation not found"),
    )

    await expect(
      procedure.handler?.({
        context: { workspace: { id: WORKSPACE_ID } },
        input: { identifier: "id:1", keyword: "hello" },
      }),
    ).rejects.toThrow("Conversation not found")

    expect(mocks.createOutgoing).not.toHaveBeenCalled()
  })

  test("sends the auto-reply text through the resolved inbox", async () => {
    mocks.findByInboundKeyword.mockResolvedValueOnce({
      flowId: null,
      text: "Welcome!",
    })
    const conversation = { id: "conv-1" }
    const contactInbox = { id: "ci-1" }
    mocks.resolveContactInboxForSend.mockResolvedValueOnce({
      conversation,
      contactInbox,
    })

    await procedure.handler?.({
      context: { workspace: { id: WORKSPACE_ID } },
      input: { identifier: "id:1", keyword: "hello" },
    })

    expect(mocks.createOutgoing).toHaveBeenCalledWith({
      conversation,
      contactInbox,
      input: { text: "Welcome!", inboxId: undefined },
      sendFrom: "api",
    })
  })
})

describe("POST /v1/contacts/{identifier}/flows", () => {
  const procedure = findProcedure("POST", "/v1/contacts/{identifier}/flows")

  test("declares the voice refusal (a manual flow send into a call)", () => {
    expect(procedure.errors).toMatchObject({
      VOICE_SEND_NOT_SUPPORTED: { status: 422 },
      SMS_OPT_IN_REQUIRED: { status: 422 },
    })
  })

  test("404s when the contact has no matching inbox", async () => {
    mocks.resolveContactInboxForSend.mockRejectedValueOnce(
      new Error("Conversation not found"),
    )

    await expect(
      procedure.handler?.({
        context: { workspace: { id: WORKSPACE_ID } },
        input: { identifier: "id:1", flowId: "flow-1" },
      }),
    ).rejects.toThrow("Conversation not found")

    expect(mocks.createOutgoing).not.toHaveBeenCalled()
  })

  test("sends the flow through the resolved inbox", async () => {
    const conversation = { id: "conv-1" }
    const contactInbox = { id: "ci-1" }
    mocks.resolveContactInboxForSend.mockResolvedValueOnce({
      conversation,
      contactInbox,
    })

    await procedure.handler?.({
      context: { workspace: { id: WORKSPACE_ID } },
      input: { identifier: "id:1", flowId: "flow-1", inboxId: "inbox-1" },
    })

    expect(mocks.createOutgoing).toHaveBeenCalledWith({
      conversation,
      contactInbox,
      input: { flowId: "flow-1", inboxId: "inbox-1" },
      sendFrom: "api",
    })
  })
})
