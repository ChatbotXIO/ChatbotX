import { beforeEach, describe, expect, test, vi } from "vitest"

// A customer sends "how much?" and, while job 1 is on its way to the AI agent,
// "that lamp". Job 1 takes it into its reply (the job BullMQ kept for it then
// stops), so the customer gets one answer, not two.

const mocks = vi.hoisted(() => ({
  appendHistory: vi.fn(),
  findDefault: vi.fn(),
  findFlow: vi.fn(),
  enqueue: vi.fn(),
  findAIContextMessages: vi.fn(),
  claimQueuedMessagesForReply: vi.fn(),
  getOrInitContext: vi.fn(),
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
    claimQueuedMessagesForReply: mocks.claimQueuedMessagesForReply,
    process: mocks.process,
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  aiAgentService: { findDefault: mocks.findDefault },
  flowService: { findBy: mocks.findFlow },
  defaultReplyThrottleService: {
    tryAcquire: vi.fn().mockResolvedValue({ result: "bypassed" }),
  },
  getContactInputAttachments: () => [],
  workspaceService: {
    findById: vi.fn(async () => ({ id: "ws-1", defaultReply: "flow-1" })),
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
    warn: vi.fn(),
  },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { sendFlow: "sendFlow" },
  integrationQueue: { add: mocks.enqueue },
}))
vi.mock("@chatbotx.io/events/context", () => ({
  webhookChannelOrigin: () => "webhook",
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
const earlier = message("m0", "contact", "hello", -60)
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

const claimed = (props: { ownedIds?: string[]; queuedIds?: string[] }) =>
  mocks.claimQueuedMessagesForReply.mockResolvedValue({
    ownedIds: new Set(props.ownedIds),
    queuedIds: new Set(props.queuedIds),
  })

describe("processAutomatedResponse — one reply for the messages the job takes", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findDefault.mockResolvedValue({ id: "agent-1", models: [] })
    mocks.findFlow.mockResolvedValue({
      id: "flow-1",
      active: true,
      currentVersionId: "v1",
    })
    mocks.process.mockResolvedValue({ status: "noMatch" })
    claimed({})
    mocks.findAIContextMessages.mockResolvedValue([earlier, howMuch, thatLamp])
    mocks.runAgentReply.mockResolvedValue({ usedFallbackText: false })
    mocks.getOrInitContext.mockResolvedValue(null)
  })

  test("answers a message it took from the queue together with its trigger", async () => {
    claimed({ ownedIds: [thatLamp.id] })

    await run()

    expect(mocks.claimQueuedMessagesForReply).toHaveBeenCalledWith(
      expect.objectContaining({ triggerMessageId: howMuch.id }),
    )
    expect(sentHistory()).toEqual([
      user("hello"),
      user("how much?"),
      user("that lamp"),
    ])
  })

  test("leaves out a message still queued for the next job's Keyword", async () => {
    claimed({ queuedIds: [thatLamp.id] })

    await run()

    expect(sentHistory()).toEqual([user("hello"), user("how much?")])
  })

  test("leaves out a message stored after the trigger that it did not take", async () => {
    await run()

    expect(sentHistory()).toEqual([user("hello"), user("how much?")])
  })

  test("keeps a reply sent after the trigger, so the model sees what was answered", async () => {
    mocks.findAIContextMessages.mockResolvedValue([
      howMuch,
      priceReply,
      thatLamp,
    ])
    claimed({ ownedIds: [thatLamp.id] })

    await run()

    expect(sentHistory()).toEqual([
      user("how much?"),
      assistant("180.000đ"),
      user("that lamp"),
    ])
  })

  test("applies the same rule to a new context and to messages appended to a cached one", async () => {
    claimed({ queuedIds: [thatLamp.id] })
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
    expect(sentHistory()).toEqual([user("hello"), user("how much?")])
  })

  test("a failed claim fails the job so its retry answers what was taken", async () => {
    mocks.claimQueuedMessagesForReply.mockRejectedValue(new Error("redis down"))

    await expect(run()).rejects.toThrow("Claiming queued messages failed")
    expect(mocks.runAgentReply).not.toHaveBeenCalled()
  })

  const poolError = new Error("Failed query", {
    cause: Object.assign(new Error("too many clients already"), {
      code: "53300",
    }),
  })

  test("a transient default agent lookup fails the job before a single reply on retry", async () => {
    mocks.findDefault.mockRejectedValueOnce(poolError)
    await expect(run()).rejects.toThrow()
    expect(mocks.runAgentReply).not.toHaveBeenCalled()
    await run()
    expect(mocks.runAgentReply).toHaveBeenCalledTimes(1)
  })

  test("a workspace without an agent retries the flow lookup before enqueueing once", async () => {
    mocks.findDefault.mockResolvedValue(undefined)
    mocks.findFlow.mockRejectedValueOnce(poolError)
    await expect(run()).rejects.toThrow()
    expect(mocks.enqueue).not.toHaveBeenCalled()
    await run()
    expect(mocks.enqueue).toHaveBeenCalledTimes(1)
  })

  test("an ambiguous Flow enqueue failure does not replay the job", async () => {
    mocks.findDefault.mockResolvedValue(undefined)
    mocks.enqueue.mockRejectedValueOnce(poolError)
    await expect(run()).resolves.toBeUndefined()
    expect(mocks.enqueue).toHaveBeenCalledTimes(1)
  })

  test("a failed fallback lookup after an AI attempt does not replay the agent", async () => {
    mocks.runAgentReply.mockResolvedValueOnce(null)
    mocks.findFlow.mockRejectedValueOnce(poolError)
    await expect(run()).resolves.toBeUndefined()
    expect(mocks.findFlow).toHaveBeenCalledOnce()
    expect(mocks.runAgentReply).toHaveBeenCalledOnce()
  })

  test("a database error during a reply cannot replay a tool or a send", async () => {
    mocks.runAgentReply.mockRejectedValueOnce(poolError)
    await expect(run()).resolves.toBeUndefined()
    expect(mocks.runAgentReply).toHaveBeenCalledOnce()
  })

  test("a permanent query error keeps the existing failure policy", async () => {
    mocks.findDefault.mockRejectedValueOnce(
      Object.assign(new Error("missing column"), { code: "42703" }),
    )
    await expect(run()).resolves.toBeUndefined()
    expect(mocks.runAgentReply).not.toHaveBeenCalled()
  })
})
