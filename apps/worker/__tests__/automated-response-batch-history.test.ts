import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

// A customer sends "how much?" and, while the AI agent is answering it, "that
// lamp". The second message is answered by the job BullMQ runs next, so this
// job's reply must not cover it — otherwise both jobs answer it.

const mocks = vi.hoisted(() => ({
  appendHistory: vi.fn(),
  findAIContextMessages: vi.fn(),
  findQueuedMessageIds: vi.fn(),
  getOrInitContext: vi.fn(),
  loggerWarn: vi.fn(),
  process: vi.fn(),
  runAgentReply: vi.fn(),
}))

vi.mock("@chatbotx.io/ai", () => ({
  AI_MESSAGE_HISTORY_LOOKBACK_MS: 1000,
  MAX_CONVERSATION_HISTORY: 50,
  systemFunctionNames: { imageReader: "imageReader", documentReader: "dr" },
}))

vi.mock("@chatbotx.io/ai/server", () => ({
  aiContextService: {
    appendHistory: mocks.appendHistory,
    getOrInitContext: mocks.getOrInitContext,
    mapContextToModelMessages: (history: { role: string; content: string }[]) =>
      history.map(({ role, content }) => ({ role, content })),
    mapDbMessagesToContext: (rows: { senderType: string; text: string }[]) =>
      rows.map((row) => ({
        role: row.senderType === "contact" ? "user" : "assistant",
        content: row.text,
      })),
  },
}))

vi.mock("@chatbotx.io/automated-response", () => ({
  automatedResponseService: {
    findQueuedMessageIds: mocks.findQueuedMessageIds,
    process: mocks.process,
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  aiAgentService: {
    findDefault: vi.fn(async () => ({ id: "agent-1", models: [] })),
  },
  getContactInputAttachments: () => [],
  workspaceService: {
    findById: vi.fn(async () => ({ id: "ws-1", defaultReply: null })),
    isActiveNow: () => true,
  },
}))

vi.mock("@chatbotx.io/database/partials", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/database/partials")>()
  return {
    ...actual,
    aiAgentProviderModels: { parse: (value: unknown) => value },
  }
})

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: vi.fn(async () => ({
    findAIContextMessages: mocks.findAIContextMessages,
    findTriggerMessage: vi.fn(async () => howMuch),
  })),
  findConversationAIContextState: vi.fn(async () => null),
  getSafeSinceTime: () => new Date(0),
}))

vi.mock("@chatbotx.io/event-bus", () => ({ emit: vi.fn() }))

vi.mock("../src/chat/handlers/send-message", () => ({
  sendTypingToChannel: vi.fn(async () => undefined),
}))

vi.mock("../src/lib/db", () => ({
  detectConversationAndContactInbox: vi.fn(async () => ({
    conversation: { id: "conv-1", workspaceId: "ws-1", botEnabled: true },
    contactInbox: {
      id: "ci-1",
      contactId: "contact-1",
      channel: "messenger",
      createdAt: new Date(0),
      lastMessageAt: new Date(0),
    },
  })),
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: mocks.loggerWarn,
  },
}))

vi.mock("../src/integration/handlers/automated-response/default-reply", () => ({
  triggerDefaultReplyFlow: vi.fn(),
}))

vi.mock("../src/integration/handlers/automated-response/global-router", () => ({
  runGlobalRouter: vi.fn(async () => "absent"),
  shouldStopAfterAutomatedResponse: (result: { status: string }) =>
    result.status === "handled",
  shouldStopAutomatedResponseAfterGlobalRouter: () => false,
}))

vi.mock(
  "../src/integration/handlers/automated-response/product-search",
  () => ({ replyWithMatchingProducts: vi.fn(async () => false) }),
)

vi.mock(
  "../src/integration/handlers/automated-response/run-agent-reply",
  () => ({ runAgentReply: mocks.runAgentReply }),
)

const { processAutomatedResponse } = await import(
  "../src/integration/handlers/automated-response"
)

const at = (seconds: number) =>
  new Date(Date.UTC(2026, 11, 18, 11, 20, seconds))
const message = (id: string, senderType: string, text: string, s: number) => ({
  id,
  senderType,
  text,
  createdAt: at(s),
})
const howMuch = message("m1", "contact", "how much?", 0)
const thatLamp = message("m2", "contact", "that lamp", 12)
const priceReply = message("r1", "bot", "180.000đ", 15)

const run = () =>
  processAutomatedResponse({
    conversationId: "conv-1",
    contactInboxId: "ci-1",
    messageId: howMuch.id,
  })

/** The history the AI agent was given. */
const sentHistory = () =>
  (mocks.runAgentReply.mock.calls[0]?.[0] as { messages: unknown[] }).messages

const user = (content: string) => ({ role: "user", content })
const assistant = (content: string) => ({ role: "assistant", content })

describe("processAutomatedResponse — the AI answers only its own messages", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.process.mockResolvedValue({ status: "noMatch", batchEnd: at(0) })
    mocks.findQueuedMessageIds.mockResolvedValue(new Set())
    mocks.findAIContextMessages.mockResolvedValue([howMuch, thatLamp])
    mocks.runAgentReply.mockResolvedValue({ usedFallbackText: false })
    mocks.getOrInitContext.mockResolvedValue(null)
  })

  test("leaves out a customer message stored after the batch, in every history source", async () => {
    mocks.getOrInitContext.mockResolvedValue({ history: [], summary: "" })
    mocks.appendHistory.mockImplementation(
      async (props: { newMessages: { message: unknown }[] }) => ({
        history: props.newMessages.map((entry) => entry.message),
        summary: "",
      }),
    )

    await run()

    const { excludeMessage } = mocks.getOrInitContext.mock.calls[0]?.[0] as {
      excludeMessage: (row: typeof howMuch) => boolean
    }
    expect([howMuch, thatLamp].map(excludeMessage)).toEqual([false, true])
    expect(sentHistory()).toEqual([user("how much?")])
  })

  test("leaves out a message still queued for the next job, even when stored before the batch end", async () => {
    mocks.process.mockResolvedValue({ status: "noMatch", batchEnd: at(12) })
    mocks.findQueuedMessageIds.mockResolvedValue(new Set([thatLamp.id]))

    await run()

    expect(sentHistory()).toEqual([user("how much?")])
  })

  test("keeps a reply sent after the batch, so the model sees what was answered", async () => {
    mocks.process.mockResolvedValue({ status: "noMatch", batchEnd: at(12) })
    mocks.findAIContextMessages.mockResolvedValue([
      howMuch,
      thatLamp,
      priceReply,
    ])

    await run()

    expect(sentHistory()).toEqual([
      user("how much?"),
      user("that lamp"),
      assistant("180.000đ"),
    ])
  })

  describe("a retry whose first attempt took the batch", () => {
    beforeEach(() => {
      mocks.process.mockResolvedValue({ status: "noEligibleMessage" })
      // The queue is read after both messages were stored.
      vi.useFakeTimers({ toFake: ["Date"], now: at(20) })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    test("leaves out a message still queued for the next job", async () => {
      mocks.findQueuedMessageIds.mockResolvedValue(new Set([thatLamp.id]))

      await run()

      expect(sentHistory()).toEqual([user("how much?")])
    })

    test("leaves out a message stored after the queue read", async () => {
      vi.setSystemTime(at(5))

      await run()

      expect(sentHistory()).toEqual([user("how much?")])
    })
  })

  test("an unreadable queue cuts the history by time only", async () => {
    mocks.findQueuedMessageIds.mockRejectedValue(new Error("redis down"))

    await run()

    expect(sentHistory()).toEqual([user("how much?")])
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv-1" }),
      expect.stringContaining("Queued messages unreadable"),
    )
  })
})
