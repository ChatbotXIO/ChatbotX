import type { AIContext } from "@chatbotx.io/ai/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  findAgent: vi.fn(),
  findDefault: vi.fn(),
  findConversation: vi.fn(),
  workspace: vi.fn(),
  get: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
  summarizeConversation: vi.fn(),
  update: vi.fn(),
}))

vi.mock("@chatbotx.io/ai/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/ai/server")>()),
  aiContextStore: {
    get: mocks.get,
    runExclusive: (_id: string, fn: () => Promise<unknown>) => fn(),
    update: mocks.update,
  },
  summarizeConversation: mocks.summarizeConversation,
}))
vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/business")>()),
  conversationService: { findBy: mocks.findConversation },
  aiAgentService: { findBy: mocks.findAgent, findDefault: mocks.findDefault },
  workspaceService: { findById: mocks.workspace },
}))
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  aiAgentQueue: { add: mocks.add },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: mocks.loggerError, warn: mocks.loggerWarn },
}))

const { handleSummarizeConversation } = await import(
  "../src/ai-agent/handlers/summarize-conversation"
)

const job = { conversationId: "conv-1", agentId: "agent-1" }
const platform = { kind: "aiPlatform", model: "chat-1" }
const own = { provider: "openai", model: "gpt-5.4-mini" }
function history(start: number, length: number) {
  return Array.from({ length }, (_, index) => ({
    role: "user" as const,
    content: `msg-${index + start}`,
    messageId: String(index + start),
    seq: index + start,
  }))
}

describe("handleSummarizeConversation", () => {
  let context: AIContext
  beforeEach(() => {
    vi.resetAllMocks()
    context = {
      markerMessageId: null,
      summary: "old",
      summarizedMessageIds: [],
      summaryRetryAfter: 0,
      history: history(0, 101),
      nextSeq: 101,
      summarizing: false,
      summarizingStartedAt: null,
      needsResummarize: false,
      updatedAt: Date.now(),
    }
    mocks.get.mockImplementation(async () => context)
    mocks.update.mockImplementation((_id, patch) => {
      Object.assign(context, patch)
    })
    mocks.findConversation.mockResolvedValue({ workspaceId: "ws-1" })
    mocks.findAgent.mockResolvedValue({ models: [own, platform] })
    mocks.findDefault.mockResolvedValue({ models: [own] })
    mocks.workspace.mockResolvedValue({
      aiPlatformEnabled: true,
      aiPlatformAutoReply: true,
    })
    mocks.summarizeConversation.mockResolvedValue({
      success: true,
      summary: "new",
    })
    mocks.add.mockResolvedValue(undefined)
  })

  test("a Platform-only agent retains all history during cooldown and compacts once on recovery", async () => {
    mocks.findAgent.mockResolvedValue({ models: [platform] })
    mocks.summarizeConversation.mockResolvedValueOnce({ success: false })
    const before = Date.now()
    await handleSummarizeConversation(job)
    expect(context).toMatchObject({
      summary: "old",
      summarizing: false,
      history: history(0, 101),
      summarizedMessageIds: [],
    })
    expect(context.summaryRetryAfter).toBeGreaterThan(before)
    await handleSummarizeConversation(job)
    expect(mocks.summarizeConversation).toHaveBeenCalledTimes(1)
    context.summaryRetryAfter = Date.now() - 1
    await handleSummarizeConversation(job)
    expect(mocks.summarizeConversation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        existingSummary: "old",
        messages: history(0, 81),
        preferredModels: [platform],
      }),
    )
    expect(context).toMatchObject({
      summary: "new",
      history: history(81, 20),
      summaryRetryAfter: 0,
    })
  })

  test("compacts 101 to 20 once, using the current agent and workspace preference", async () => {
    await handleSummarizeConversation(job)
    expect(mocks.findAgent).toHaveBeenCalledWith({
      where: { id: "agent-1", workspaceId: "ws-1" },
    })
    expect(mocks.workspace).toHaveBeenCalledWith({ id: "ws-1", fresh: true })
    expect(mocks.summarizeConversation).toHaveBeenCalledWith({
      existingSummary: "old",
      messages: history(0, 81),
      preferredModels: [platform, own],
      workspaceId: "ws-1",
    })
    expect(context.history).toEqual(history(81, 20))
    expect(context.summarizedMessageIds).toHaveLength(81)
    expect(context).toMatchObject({
      summary: "new",
      summarizing: false,
      nextSeq: 101,
    })
    await handleSummarizeConversation(job)
    expect(mocks.summarizeConversation).toHaveBeenCalledOnce()
    expect(mocks.add).not.toHaveBeenCalled()
  })

  test.each([
    [false, true],
    [true, false],
    [false, false],
  ])("respects current switch values %s/%s", async (enabled, autoReply) => {
    mocks.workspace.mockResolvedValue({
      aiPlatformEnabled: enabled,
      aiPlatformAutoReply: autoReply,
    })
    await handleSummarizeConversation(job)
    expect(mocks.summarizeConversation).toHaveBeenCalledWith(
      expect.objectContaining({ preferredModels: [own] }),
    )
  })

  test("accepts a legacy job and messages without seq, and recovers a stale claim", async () => {
    context.summarizing = true
    context.summarizingStartedAt = Date.now() - 600_000
    context.history = history(0, 25).map(({ messageId, role, content }) => ({
      messageId,
      role,
      content,
    }))
    await handleSummarizeConversation({ conversationId: job.conversationId })
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining("stale"),
    )
    expect(mocks.findDefault).toHaveBeenCalledWith("ws-1")
    expect(mocks.summarizeConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        preferredModels: [{ kind: "aiPlatform", model: "" }, own],
      }),
    )
    expect(context.history).toHaveLength(20)
    expect(context.history[0].messageId).toBe("5")
  })

  test.each([
    "invalidSummary",
    "unavailable",
    "providerError",
  ])("keeps history and backs off on %s", async (reason) => {
    mocks.summarizeConversation.mockResolvedValue({ success: false, reason })
    await handleSummarizeConversation(job)
    expect(context.summary).toBe("old")
    expect(context.history).toEqual(history(0, 101))
    expect(context.summaryRetryAfter).toBeGreaterThan(Date.now())
    expect(context.summarizing).toBe(false)
    await handleSummarizeConversation(job)
    expect(mocks.summarizeConversation).toHaveBeenCalledOnce()
    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("a concurrent job skips a fresh claim and new messages survive truncation in flight", async () => {
    mocks.summarizeConversation.mockImplementation(async () => {
      await handleSummarizeConversation(job)
      context.history = history(10, 150)
      context.nextSeq = 160
      return { success: true, summary: "new" }
    })
    await handleSummarizeConversation(job)
    expect(mocks.summarizeConversation).toHaveBeenCalledOnce()
    expect(context.history).toEqual(history(81, 79))
    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("never commits a late result into a reset or reclaimed context", async () => {
    mocks.summarizeConversation.mockImplementation(() => {
      context.summarizingStartedAt = Date.now() + 1000
      context.history = history(0, 1)
      context.summary = ""
      return { success: true, summary: "old private data" }
    })
    await handleSummarizeConversation(job)
    expect(context.history).toEqual(history(0, 1))
    expect(context.summary).toBe("")
    expect(context.summarizing).toBe(true)
  })

  test("requeues a new window under a fresh ID and absorbs an enqueue failure after commit", async () => {
    mocks.summarizeConversation.mockImplementation(() => {
      context.history = history(40, 150)
      context.nextSeq = 190
      return { success: true, summary: "new" }
    })
    mocks.add.mockRejectedValue(new Error("queue down"))
    await handleSummarizeConversation(job)
    expect(mocks.add).toHaveBeenCalledWith(
      "summarizeConversation",
      expect.objectContaining({ data: job }),
      expect.objectContaining({ jobId: "summarize-conv-1-81" }),
    )
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining("Failed to requeue"),
    )
    expect(context.summary).toBe("new")
    expect(context.summarizing).toBe(false)
  })

  test("releases the claim on an unexpected exception so the worker can retry", async () => {
    mocks.summarizeConversation.mockRejectedValue(
      new Error("storage unavailable"),
    )
    await expect(handleSummarizeConversation(job)).rejects.toThrow(
      "storage unavailable",
    )
    expect(context.summarizing).toBe(false)
    expect(context.history).toHaveLength(101)
  })

  test("still throws the original error when releasing the claim fails", async () => {
    mocks.summarizeConversation.mockRejectedValue(new Error("original error"))
    mocks.update
      .mockImplementationOnce((_id, patch) => {
        Object.assign(context, patch)
      })
      .mockRejectedValueOnce(new Error("redis down"))
    await expect(handleSummarizeConversation(job)).rejects.toThrow(
      "original error",
    )
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining("Failed to reset stuck"),
    )
  })
})
