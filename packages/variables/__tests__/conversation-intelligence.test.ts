import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockVariableValues, mockLoggerError } = vi.hoisted(() => ({
  mockVariableValues: vi.fn(),
  mockLoggerError: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationIntelligenceService: { variableValues: mockVariableValues },
}))

vi.mock("../src/logger", () => ({
  logger: { debug: vi.fn(), error: mockLoggerError, info: vi.fn() },
}))

const { getConversationInsights } = await import(
  "../src/helpers/conversation-intelligence"
)

const values = {
  summary: "Khách muốn đổi size áo khoác đơn DH-2051.",
  nextAction: "Gửi mã vận đơn mới trước 10h sáng mai.",
  outcome: "WAITING_BUSINESS" as const,
  intents: ["Đổi hàng"],
}

const contextFor = (conversationId: string | null) =>
  ({
    contact: { id: "contact-1", workspaceId: "workspace-1" },
    contactInbox: null,
    conversation: conversationId ? { id: conversationId } : null,
    workspace: null,
  }) as unknown as Parameters<typeof getConversationInsights>[0]

describe("getConversationInsights", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("reads the running conversation's analysis", async () => {
    mockVariableValues.mockResolvedValue(values)

    await expect(getConversationInsights(contextFor("conv-1"))).resolves.toBe(
      values,
    )
    expect(mockVariableValues).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      conversationId: "conv-1",
    })
  })

  test("falls back to the contact when no conversation runs", async () => {
    mockVariableValues.mockResolvedValue(null)

    await expect(getConversationInsights(contextFor(null))).resolves.toBeNull()
    expect(mockVariableValues).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      conversationId: undefined,
    })
  })

  test("loads once per render however many fields use it", async () => {
    mockVariableValues.mockResolvedValue(values)
    const context = contextFor("conv-1")

    await getConversationInsights(context)
    await getConversationInsights(context)
    await getConversationInsights(contextFor("conv-1"))

    expect(mockVariableValues).toHaveBeenCalledTimes(2)
  })

  test("renders blank instead of failing the message", async () => {
    mockVariableValues.mockRejectedValue(new Error("db down"))

    await expect(
      getConversationInsights(contextFor("conv-1")),
    ).resolves.toBeNull()
    expect(mockLoggerError).toHaveBeenCalledOnce()
  })
})
