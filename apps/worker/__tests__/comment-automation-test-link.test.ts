import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  consume: vi.fn(),
  findMessengerOrFail: vi.fn(),
  flowExists: vi.fn(),
  sendMessageWithRender: vi.fn(),
  integrationQueueAdd: vi.fn(),
  getAll: vi.fn(),
  replaceAll: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  commentAutomationTestLinkService: { consume: mocks.consume },
  commentAutomationService: { findMessengerOrFail: mocks.findMessengerOrFail },
  flowService: { exists: mocks.flowExists },
}))
vi.mock("@chatbotx.io/variables", () => ({
  contactVariableService: {
    getAll: mocks.getAll,
    replaceAll: mocks.replaceAll,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { sendFlow: "sendFlow" },
  integrationQueue: { add: mocks.integrationQueueAdd },
}))
vi.mock("@chatbotx.io/events/context", () => ({
  webhookChannelOrigin: () => ({ source: "webhook" }),
}))
vi.mock("../src/integration/utils/message", () => ({
  sendMessageWithRender: mocks.sendMessageWithRender,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { runCommentAutomationTestRef } = await import(
  "../src/integration/handlers/comment-automation/test-link"
)

const conversation = { id: "conv-1", workspaceId: "ws-1" } as never
const contactInbox = {
  id: "ci-1",
  contactId: "contact-1",
  inboxId: "inbox-1",
} as never

const payload = {
  workspaceId: "ws-1",
  automationId: "auto-1",
  inboxId: "inbox-1",
  replyRuleId: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getAll.mockResolvedValue({ first_name: "An" })
  mocks.replaceAll.mockImplementation(({ text }: { text: string }) =>
    Promise.resolve(text.replace("{{first_name}}", "An")),
  )
  mocks.findMessengerOrFail.mockResolvedValue({
    id: "auto-1",
    privateReply: { type: "text", value: "Chào {{first_name}}" },
    replyRules: [
      {
        id: "rule-1",
        privateReply: { type: "flow", value: "flow-1" },
      },
    ],
  })
  mocks.flowExists.mockResolvedValue(true)
})

describe("comment automation test link", () => {
  test("sends the private reply text with the opener's variables", async () => {
    mocks.consume.mockResolvedValue(payload)

    await runCommentAutomationTestRef({
      token: "t",
      conversation,
      contactInbox,
    })

    expect(mocks.sendMessageWithRender).toHaveBeenCalledWith(
      "conv-1",
      "Chào An",
    )
  })

  test("a reply rule's flow is started in the conversation", async () => {
    mocks.consume.mockResolvedValue({ ...payload, replyRuleId: "rule-1" })

    await runCommentAutomationTestRef({
      token: "t",
      conversation,
      contactInbox,
    })

    expect(mocks.integrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      expect.objectContaining({
        data: expect.objectContaining({ flowId: "flow-1" }),
      }),
    )
    expect(mocks.sendMessageWithRender).not.toHaveBeenCalled()
  })

  test("an expired or used link sends nothing", async () => {
    mocks.consume.mockResolvedValue(null)

    await runCommentAutomationTestRef({
      token: "t",
      conversation,
      contactInbox,
    })

    expect(mocks.findMessengerOrFail).not.toHaveBeenCalled()
    expect(mocks.sendMessageWithRender).not.toHaveBeenCalled()
  })

  test("a link opened on another workspace or Page sends nothing", async () => {
    mocks.consume.mockResolvedValue({ ...payload, inboxId: "other-page" })

    await runCommentAutomationTestRef({
      token: "t",
      conversation,
      contactInbox,
    })

    mocks.consume.mockResolvedValue({ ...payload, workspaceId: "ws-2" })
    await runCommentAutomationTestRef({
      token: "t",
      conversation,
      contactInbox,
    })

    expect(mocks.findMessengerOrFail).not.toHaveBeenCalled()
    expect(mocks.sendMessageWithRender).not.toHaveBeenCalled()
  })
})
