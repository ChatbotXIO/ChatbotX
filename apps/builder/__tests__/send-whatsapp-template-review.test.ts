import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockFindByOrFail,
  mockResolveContactInbox,
  mockEnqueueTemplate,
  mockAssertDirectMessageAllowed,
} = vi.hoisted(() => ({
  mockFindByOrFail: vi.fn(),
  mockResolveContactInbox: vi.fn(),
  mockEnqueueTemplate: vi.fn(),
  mockAssertDirectMessageAllowed: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactInboxService: { listByContactId: vi.fn() },
  conversationService: {
    findByOrFail: mockFindByOrFail,
    resolveContactInboxForConversation: mockResolveContactInbox,
  },
  reviewService: { assertDirectMessageAllowed: mockAssertDirectMessageAllowed },
  enqueueWhatsappTemplateToConversation: mockEnqueueTemplate,
}))

const { sendWhatsappTemplateToConversation } = await import(
  "../src/features/messages/lib/send-whatsapp-template"
)

const send = () =>
  sendWhatsappTemplateToConversation({
    workspaceId: "ws-1",
    conversationId: "conv-1",
    request: { templateId: "t-1", inboxId: "inbox-1" } as never,
    sender: { initiatedBy: "api" },
    sendFrom: "api",
  })

describe("sendWhatsappTemplateToConversation", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a conversation the review rule refuses resolves no inbox and queues nothing", async () => {
    const conversation = {
      id: "conv-1",
      contactId: "c-1",
      sourceId: "review:11640681410281472",
    }
    mockFindByOrFail.mockResolvedValue(conversation)
    mockAssertDirectMessageAllowed.mockImplementationOnce(() => {
      throw Object.assign(new Error("not supported"), {
        code: "reviewActionNotSupported",
        httpStatusCode: 422,
      })
    })

    await expect(send()).rejects.toMatchObject({
      code: "reviewActionNotSupported",
      httpStatusCode: 422,
    })
    expect(mockAssertDirectMessageAllowed).toHaveBeenCalledWith(conversation)
    expect(mockResolveContactInbox).not.toHaveBeenCalled()
    expect(mockEnqueueTemplate).not.toHaveBeenCalled()
  })

  test("queues for any other conversation", async () => {
    mockFindByOrFail.mockResolvedValue({
      id: "conv-1",
      contactId: "c-1",
      sourceId: null,
    })
    mockResolveContactInbox.mockResolvedValue({
      id: "ci-1",
      channel: "whatsapp",
    })

    await send()

    expect(mockEnqueueTemplate).toHaveBeenCalledOnce()
    expect(mockEnqueueTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: "t-1",
        initiatedBy: "api",
        sendFrom: "api",
      }),
    )
  })
})
