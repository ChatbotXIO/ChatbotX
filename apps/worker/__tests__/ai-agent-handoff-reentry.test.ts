import { MockLanguageModelV4, simulateReadableStream } from "ai/test"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  actionExecutor: vi.fn(),
  aiAgentFindDefault: vi.fn(),
  automatedResponseEnqueue: vi.fn(),
  conversationFindBy: vi.fn(),
  createReplyModel: vi.fn(),
  emit: vi.fn(),
  findTriggerMessage: vi.fn(),
  getSafeSinceTime: vi.fn(),
  loggerInfo: vi.fn(),
  streamText: vi.fn(),
  workspaceFindById: vi.fn(),
  workspaceIsActiveNow: vi.fn(),
}))

vi.mock("@chatbotx.io/automated-response", () => ({
  automatedResponseService: { enqueue: mocks.automatedResponseEnqueue },
}))
vi.mock("@chatbotx.io/business", () => ({
  aiAgentService: { findDefault: mocks.aiAgentFindDefault },
  conversationService: { findBy: mocks.conversationFindBy },
  workspaceService: {
    findById: mocks.workspaceFindById,
    isActiveNow: mocks.workspaceIsActiveNow,
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: async () => ({
    findTriggerMessage: mocks.findTriggerMessage,
  }),
  getSafeSinceTime: mocks.getSafeSinceTime,
}))
vi.mock("@chatbotx.io/event-bus", () => ({
  emit: mocks.emit,
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: {
    runExclusive: async ({ fn }: { fn: () => Promise<unknown> }) => await fn(),
  },
}))
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  streamText: mocks.streamText,
}))
vi.mock("../src/lib/ai/reply-model", () => ({
  createReplyModel: mocks.createReplyModel,
  getProviderName: () => "openai",
}))
vi.mock("../src/lib/db", () => ({
  detectConversationAndContactInbox: async () => ({
    conversation: {
      id: "conversation-1",
      workspaceId: "workspace-1",
      contactId: "contact-1",
    },
    contactInbox: {
      id: "contact-inbox-1",
      channel: "webchat",
      inboxId: "inbox-9",
      createdAt: new Date("2026-09-01T00:00:00.000Z"),
      lastMessageAt: new Date("2026-09-28T00:00:00.000Z"),
    },
  }),
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: mocks.loggerInfo, warn: vi.fn() },
}))
vi.mock("../src/integration/handlers/ai-agent-actions/action-executor", () => ({
  executeAIAgentAction: mocks.actionExecutor,
}))

const { processHandoffReentry } = await import(
  "../src/integration/handlers/ai-agent-actions/handoff-reentry"
)

const data = {
  conversationId: "conversation-1",
  contactInboxId: "contact-inbox-1",
  messageId: "message-1",
}

describe("processHandoffReentry", () => {
  beforeEach(() => {
    // Reset, not clear: an unused "once" value must not reach the next test.
    vi.resetAllMocks()
    mocks.automatedResponseEnqueue.mockResolvedValue(undefined)
    mocks.emit.mockResolvedValue(undefined)
    mocks.getSafeSinceTime.mockReturnValue(new Date("2026-09-21T00:00:00.000Z"))
    mocks.workspaceFindById.mockResolvedValue({ id: "workspace-1" })
    mocks.workspaceIsActiveNow.mockReturnValue(true)
    mocks.findTriggerMessage.mockResolvedValue({
      senderType: "contact",
      text: "Tôi muốn xem thông tin tự động trước, chưa cần gặp nhân viên.",
    })
    mocks.aiAgentFindDefault.mockResolvedValue({
      id: "agent-1",
      actionPrompt: null,
      actionRules: [
        {
          id: "return-to-bot",
          when: "Khách muốn xem thông tin tự động trước.",
          actions: [{ id: "enable-bot", type: "transfer_to_bot" }],
        },
      ],
      models: [{ provider: "openai", model: "gpt-test" }],
      temperature: 0,
    })
    mocks.createReplyModel.mockResolvedValue({ model: {} })
    mocks.actionExecutor.mockResolvedValue({
      actionId: "enable-bot",
      outcome: "executed",
      reason: "ok",
    })
  })

  test("enables bot only after the classifier selects the configured rule with valid evidence", async () => {
    mocks.conversationFindBy
      .mockResolvedValueOnce({ botEnabled: false })
      .mockResolvedValueOnce({ botEnabled: true })
    mocks.streamText.mockImplementation(async ({ tools }) => {
      await tools.select_handoff_reentry_rule.execute(
        {
          matches: [
            {
              ruleId: "return-to-bot",
              whenEvidence: "muốn xem thông tin tự động trước",
              returnToBotEvidence: "chưa cần gặp nhân viên",
            },
          ],
        },
        { context: undefined, messages: [], toolCallId: "tool-1" },
      )
      return { text: Promise.resolve("") }
    })

    await processHandoffReentry(data)

    expect(mocks.streamText).toHaveBeenCalledWith(
      expect.objectContaining({
        toolChoice: {
          type: "tool",
          toolName: "select_handoff_reentry_rule",
        },
        tools: { select_handoff_reentry_rule: expect.anything() },
        temperature: 0,
      }),
    )
    expect(mocks.actionExecutor).toHaveBeenCalledWith(
      expect.objectContaining({
        action: { id: "enable-bot", type: "transfer_to_bot" },
      }),
    )
    expect(mocks.loggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "executed", actionToolCalled: true }),
      expect.any(String),
    )
    expect(mocks.automatedResponseEnqueue).toHaveBeenCalledWith({
      conversationId: "conversation-1",
      contactInboxId: "contact-inbox-1",
      messageId: "message-1",
      messageText:
        "Tôi muốn xem thông tin tự động trước, chưa cần gặp nhân viên.",
      workspaceId: "workspace-1",
    })
    expect(mocks.emit).not.toHaveBeenCalled()
    expect(mocks.findTriggerMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sinceTime: new Date("2026-09-21T00:00:00.000Z"),
      }),
    )
  })

  test("forwards the trigger message when the bot is already enabled", async () => {
    mocks.conversationFindBy.mockResolvedValue({ botEnabled: true })

    await processHandoffReentry(data)

    expect(mocks.findTriggerMessage).toHaveBeenCalledOnce()
    expect(mocks.automatedResponseEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "message-1",
        messageText:
          "Tôi muốn xem thông tin tự động trước, chưa cần gặp nhân viên.",
      }),
    )
    expect(mocks.createReplyModel).not.toHaveBeenCalled()
    expect(mocks.streamText).not.toHaveBeenCalled()
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  test("an own key failing inside the stream hands over to backup credit", async () => {
    mocks.workspaceFindById.mockResolvedValue({
      aiPlatformEnabled: true,
      aiPlatformAutoReply: false,
      aiPlatformFallback: true,
    })
    mocks.conversationFindBy.mockResolvedValue({ botEnabled: false })
    mocks.streamText
      .mockImplementationOnce(({ onError }) => {
        onError({ error: new Error("quota") })
        return { text: Promise.resolve("") }
      })
      .mockResolvedValue({ text: Promise.resolve("") })

    await processHandoffReentry(data)

    expect(
      mocks.createReplyModel.mock.calls.map(([input]) => input.providerInfo),
    ).toEqual([
      { provider: "openai", model: "gpt-test" },
      { kind: "aiPlatform", model: "" },
    ])
    expect(mocks.streamText).toHaveBeenCalledTimes(2)
  })

  describe("with backup credit and the real stream", () => {
    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    }
    const finish = (unified: "stop" | "tool-calls" | "error") => ({
      type: "finish" as const,
      finishReason: { unified, raw: unified },
      usage,
    })
    const select = (matches: unknown[]) => ({
      type: "tool-call" as const,
      toolCallId: "call-1",
      toolName: "select_handoff_reentry_rule",
      input: JSON.stringify({ matches }),
    })
    const match = {
      ruleId: "return-to-bot",
      whenEvidence: "muốn xem thông tin tự động trước",
      returnToBotEvidence: "chưa cần gặp nhân viên",
    }
    const lateError = { type: "error" as const, error: new Error("late") }
    type Chunk = ReturnType<typeof finish | typeof select> | typeof lateError
    const modelStreaming = (chunks: Chunk[]) =>
      new MockLanguageModelV4({
        doStream: async () => ({ stream: simulateReadableStream({ chunks }) }),
      })

    let credit: MockLanguageModelV4
    beforeEach(async () => {
      const { streamText } = await vi.importActual<typeof import("ai")>("ai")
      mocks.streamText.mockImplementation(streamText)
      mocks.workspaceFindById.mockResolvedValue({
        aiPlatformEnabled: true,
        aiPlatformAutoReply: false,
        aiPlatformFallback: true,
      })
      mocks.conversationFindBy.mockResolvedValue({ botEnabled: false })
      credit = modelStreaming([select([]), finish("tool-calls")])
    })
    const useOwn = (chunks: Chunk[]) =>
      mocks.createReplyModel
        .mockResolvedValueOnce({ model: modelStreaming(chunks) })
        .mockResolvedValueOnce({ model: credit })

    test.each([
      ["no output", [finish("error")]],
      [
        "an unusable selection",
        [select([{ ruleId: "unknown" }]), finish("error")],
      ],
      ["an error part", [lateError, finish("error")]],
    ])("a stream ending in an error after %s moves to credit", async (_, chunks) => {
      useOwn(chunks)
      await processHandoffReentry(data)
      expect(credit.doStreamCalls).toHaveLength(1)
    })

    test.each([
      ["no match", [select([]), lateError]],
      ["no match, error finish", [select([]), finish("error")]],
      ["no tool call", [finish("stop")]],
    ])("a completed answer is not asked again on credit: %s", async (_, chunks) => {
      useOwn(chunks)
      await processHandoffReentry(data)
      expect(credit.doStreamCalls).toHaveLength(0)
      expect(mocks.actionExecutor).not.toHaveBeenCalled()
      expect(mocks.loggerInfo).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "no_match" }),
        expect.any(String),
      )
    })

    test("a valid selection followed by a late error runs the action once", async () => {
      mocks.conversationFindBy
        .mockResolvedValueOnce({ botEnabled: false })
        .mockResolvedValue({ botEnabled: true })
      useOwn([select([match]), lateError])
      await processHandoffReentry(data)
      expect(credit.doStreamCalls).toHaveLength(0)
      expect(mocks.actionExecutor).toHaveBeenCalledOnce()
      expect(mocks.automatedResponseEnqueue).toHaveBeenCalledOnce()
    })

    test("a failed forward fails the job without asking credit; the retry only forwards", async () => {
      mocks.conversationFindBy
        .mockResolvedValueOnce({ botEnabled: false })
        .mockResolvedValue({ botEnabled: true })
      mocks.automatedResponseEnqueue.mockRejectedValueOnce(
        new Error("redis down"),
      )
      useOwn([select([match]), finish("tool-calls")])

      await expect(processHandoffReentry(data)).rejects.toThrow("redis down")
      await processHandoffReentry(data)

      expect(credit.doStreamCalls).toHaveLength(0)
      expect(mocks.streamText).toHaveBeenCalledOnce()
      expect(mocks.actionExecutor).toHaveBeenCalledOnce()
      expect(mocks.automatedResponseEnqueue).toHaveBeenCalledTimes(2)
    })

    test("a failed outcome event does not fail the job, which would ask again", async () => {
      mocks.emit.mockRejectedValue(new Error("redis down"))
      useOwn([select([]), finish("tool-calls")])
      await expect(processHandoffReentry(data)).resolves.toBeUndefined()
      expect(credit.doStreamCalls).toHaveLength(0)
    })
  })

  test("emits one failure event for a final no-match outcome", async () => {
    mocks.conversationFindBy.mockResolvedValue({ botEnabled: false })
    mocks.streamText.mockResolvedValue({ text: Promise.resolve("") })

    await processHandoffReentry(data)

    expect(mocks.automatedResponseEnqueue).not.toHaveBeenCalled()
    expect(mocks.emit).toHaveBeenCalledOnce()
    expect(mocks.emit).toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.objectContaining({
        eventType: "message:bot_received",
        hasResponse: false,
        messageId: "message-1",
        channel: "webchat",
        inboxId: "inbox-9",
      }),
    )
  })

  test("keeps human handoff when a classifier falsely selects alo", async () => {
    mocks.conversationFindBy.mockResolvedValue({ botEnabled: false })
    mocks.findTriggerMessage.mockResolvedValue({
      senderType: "contact",
      text: "alo",
    })
    mocks.streamText.mockImplementation(async ({ tools }) => {
      await tools.select_handoff_reentry_rule.execute(
        {
          matches: [
            {
              ruleId: "return-to-bot",
              whenEvidence: "alo",
              returnToBotEvidence: "alo",
            },
          ],
        },
        { context: undefined, messages: [], toolCallId: "tool-1" },
      )
      return { text: Promise.resolve("") }
    })

    await processHandoffReentry(data)

    expect(mocks.actionExecutor).not.toHaveBeenCalled()
    expect(mocks.automatedResponseEnqueue).not.toHaveBeenCalled()
    expect(mocks.loggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "no_match",
        reason: "invalid_evidence",
      }),
      expect.any(String),
    )
  })

  test("keeps human handoff when classifier evidence is not quoted from the message", async () => {
    mocks.conversationFindBy.mockResolvedValue({ botEnabled: false })
    mocks.streamText.mockImplementation(async ({ tools }) => {
      await tools.select_handoff_reentry_rule.execute(
        {
          matches: [
            {
              ruleId: "return-to-bot",
              whenEvidence: "tôi muốn dùng chatbot ngay",
              returnToBotEvidence: "không cần nhân viên",
            },
          ],
        },
        { context: undefined, messages: [], toolCallId: "tool-1" },
      )
      return { text: Promise.resolve("") }
    })

    await processHandoffReentry(data)

    expect(mocks.actionExecutor).not.toHaveBeenCalled()
    expect(mocks.automatedResponseEnqueue).not.toHaveBeenCalled()
  })

  test("does not call a model when the workspace is inactive", async () => {
    mocks.workspaceIsActiveNow.mockReturnValue(false)

    await processHandoffReentry(data)

    expect(mocks.conversationFindBy).not.toHaveBeenCalled()
    expect(mocks.findTriggerMessage).not.toHaveBeenCalled()
    expect(mocks.createReplyModel).not.toHaveBeenCalled()
    expect(mocks.streamText).not.toHaveBeenCalled()
    expect(mocks.automatedResponseEnqueue).not.toHaveBeenCalled()
    expect(mocks.emit).toHaveBeenCalledOnce()
  })

  test("does not create a model call when no standalone transfer-to-bot rule exists", async () => {
    mocks.conversationFindBy.mockResolvedValue({ botEnabled: false })
    mocks.aiAgentFindDefault.mockResolvedValue({
      id: "agent-1",
      actionRules: [
        {
          id: "mixed-rule",
          when: "unsafe to run during handoff",
          actions: [
            { id: "enable-bot", type: "transfer_to_bot" },
            { id: "archive", type: "archive" },
          ],
        },
      ],
      models: [{ provider: "openai", model: "gpt-test" }],
    })

    await processHandoffReentry(data)

    expect(mocks.createReplyModel).not.toHaveBeenCalled()
    expect(mocks.streamText).not.toHaveBeenCalled()
    expect(mocks.actionExecutor).not.toHaveBeenCalled()
  })
})
