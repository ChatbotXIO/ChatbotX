import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  receiveMessage: vi.fn(),
  recordWhatsappCallPermissionReply: vi.fn(),
  resolveIncomingTextRouting: vi.fn(),
  enqueue: vi.fn(),
  dispatchStoryAutomation: vi.fn(),
  order: [] as string[],
}))

vi.mock("@chatbotx.io/automated-response", () => ({
  automatedResponseService: {
    enqueue: mocks.enqueue,
    enqueueHandoffReentry: vi.fn(),
  },
  isKeywordMediaFileType: () => false,
}))
vi.mock("@chatbotx.io/business", () => ({
  conversationService: { ensureActive: vi.fn() },
  getContactInputAttachments: () => [],
}))
vi.mock("@chatbotx.io/event-bus", () => ({ emit: vi.fn() }))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {},
  integrationQueue: { add: vi.fn() },
}))
vi.mock("../src/integration/routing", () => ({
  resolveIncomingTextRouting: mocks.resolveIncomingTextRouting,
}))
vi.mock("../src/integration/story-automation-dispatch", () => ({
  dispatchStoryAutomation: mocks.dispatchStoryAutomation,
}))
vi.mock("../src/integration/handlers/received-message", () => ({
  receiveMessage: mocks.receiveMessage,
}))
vi.mock("../src/integration/handlers/whatsapp-call-permission-reply", () => ({
  recordWhatsappCallPermissionReply: mocks.recordWhatsappCallPermissionReply,
}))

const { processIncomingMessage } = await import(
  "../src/integration/handlers/incoming-message"
)

const data = {} as never

const received = (over: Record<string, unknown> = {}) => ({
  message: {
    id: "m1",
    senderType: "contact",
    text: "hi",
    contentType: "text",
    contactInboxId: "ci-1",
    workspaceId: "ws-1",
    conversationId: "c1",
    createdAt: new Date(),
  },
  conversation: { id: "c1", workspaceId: "ws-1" },
  postbackAction: null,
  quickReplyAction: null,
  channelType: "messenger",
  inboxId: "i1",
  inboxChannel: "messenger",
  suppressAutomation: false,
  stepInputSkipHandled: false,
  recordConversionOccurrences: vi.fn(() => {
    mocks.order.push("conversion")
    return Promise.resolve()
  }),
  recordWebhookEvent: vi.fn(() => Promise.resolve()),
  ...over,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.order.length = 0
  mocks.recordWhatsappCallPermissionReply.mockResolvedValue(false)
  mocks.dispatchStoryAutomation.mockResolvedValue(false)
  mocks.resolveIncomingTextRouting.mockResolvedValue({
    type: "automatedResponse",
    conversation: { id: "c1", workspaceId: "ws-1" },
  })
  mocks.enqueue.mockImplementation(() => {
    mocks.order.push("routing")
    return Promise.resolve(true)
  })
})

describe("processIncomingMessage: the conversion occurrence is the last step", () => {
  test("it runs after the routing of the message", async () => {
    mocks.receiveMessage.mockResolvedValue(received())

    await processIncomingMessage(data)

    expect(mocks.order).toEqual(["routing", "conversion"])
  })

  test("the webhook event is recorded after the conversion occurrence, the very last step", async () => {
    const step = received({
      recordWebhookEvent: vi.fn(() => {
        mocks.order.push("webhook")
        return Promise.resolve()
      }),
    })
    mocks.receiveMessage.mockResolvedValue(step)

    await processIncomingMessage(data)

    expect(mocks.order).toEqual(["routing", "conversion", "webhook"])
  })

  test.each([
    ["a redelivery with no new message", { message: null }],
    ["a standby delivery", { suppressAutomation: true }],
    ["a skip tap", { stepInputSkipHandled: true }],
  ])("it still runs when the routing returns early: %s", async (_name, over) => {
    const step = received(over)
    mocks.receiveMessage.mockResolvedValue(step)

    await processIncomingMessage(data)

    expect(step.recordConversionOccurrences).toHaveBeenCalledTimes(1)
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a failed routing fails the job before the occurrence is stored", async () => {
    const step = received()
    mocks.receiveMessage.mockResolvedValue(step)
    mocks.enqueue.mockRejectedValue(new Error("redis down"))

    await expect(processIncomingMessage(data)).rejects.toThrow("redis down")

    expect(step.recordConversionOccurrences).not.toHaveBeenCalled()
  })

  test("a failed store fails the job after the routing ran once", async () => {
    const step = received({
      recordConversionOccurrences: vi
        .fn()
        .mockRejectedValue(new Error("db down")),
    })
    mocks.receiveMessage.mockResolvedValue(step)

    await expect(processIncomingMessage(data)).rejects.toThrow("db down")

    expect(mocks.enqueue).toHaveBeenCalledTimes(1)
  })

  test("a message the channel did not produce stores nothing", async () => {
    mocks.receiveMessage.mockResolvedValue(null)

    await expect(processIncomingMessage(data)).resolves.toBeUndefined()
  })
})
