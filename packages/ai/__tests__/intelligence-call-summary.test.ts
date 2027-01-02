import { beforeEach, expect, test, vi } from "vitest"

const m = vi.hoisted(() => ({
  claim: vi.fn(),
  settle: vi.fn(),
  notify: vi.fn(),
  models: vi.fn(),
  resolve: vi.fn(),
  generate: vi.fn(),
  operation: vi.fn(),
}))
vi.mock("@chatbotx.io/business", () => ({
  callIntelligenceService: { claim: m.claim, settle: m.settle },
  intelligenceException: (reason: string) => new Error(reason),
  whatsappCallSummaryService: { notifySummary: m.notify },
}))
vi.mock("@chatbotx.io/business/ai-platform/runtime", () => ({
  withPlatformOperation: m.operation,
}))
vi.mock("../src/server/services/conversation-analysis", () => ({
  intelligenceReasoningSettings: () => ({}),
  intelligenceTokenBudget: (_model: unknown, _effort: string, tokens: number) =>
    tokens + 2048,
}))
vi.mock("../src/server/services/conversation-intelligence-models", () => ({
  effectiveIntelligenceModels: m.models,
  resolveIntelligenceModel: m.resolve,
}))
vi.mock("ai", () => ({
  generateText: m.generate,
  Output: { object: (v: unknown) => v },
}))

import { generateIntelligenceCallSummary } from "../src/server/services/intelligence-call-summary"

beforeEach(() => {
  vi.clearAllMocks()
  m.claim.mockResolvedValue({
    lease: { leaseId: "lease", sourceHash: "hash", attempts: 2 },
    setting: { orderedModels: [], reasoning: "low" },
    text: "Synthetic transcript",
    language: "vi",
  })
  m.models.mockResolvedValue([{ model: "primary" }, { model: "fallback" }])
  m.resolve.mockResolvedValue({ model: "fake", modelId: "fake-id" })
  m.generate.mockResolvedValue({
    output: {
      summary: "Test summary",
      keyPoints: null,
      actionItems: ["Follow up"],
    },
  })
  m.settle.mockResolvedValue(true)
  m.notify.mockResolvedValue(undefined)
  m.operation.mockImplementation((_context, run) => run())
})
test("uses the durable fallback attempt, shared operation identity and commits before notifying", async () => {
  expect(await generateIntelligenceCallSummary("1", "2")).toEqual({
    summary: "Test summary",
    keyPoints: undefined,
    actionItems: ["Follow up"],
  })
  expect(m.resolve).toHaveBeenCalledWith("1", { model: "fallback" })
  expect(m.operation).toHaveBeenCalledWith(
    expect.objectContaining({ operationId: "ci-call-2-lease", attempt: 2 }),
    expect.any(Function),
  )
  expect(m.generate).toHaveBeenCalledWith(
    expect.objectContaining({
      maxRetries: 0,
      maxOutputTokens: 6048,
      abortSignal: expect.any(AbortSignal),
    }),
  )
  expect(m.settle.mock.invocationCallOrder[0]).toBeLessThan(
    m.notify.mock.invocationCallOrder[0] ?? 0,
  )
})
test("unchanged summary is reused without resolving or charging a model", async () => {
  m.claim.mockResolvedValue({ reused: { summary: "Saved" } })
  expect(await generateIntelligenceCallSummary("1", "2")).toEqual({
    summary: "Saved",
  })
  expect(m.models).not.toHaveBeenCalled()
  expect(m.generate).not.toHaveBeenCalled()
})
test("missing model releases the lease and never invokes generation", async () => {
  m.models.mockResolvedValue([])
  await expect(generateIntelligenceCallSummary("1", "2")).rejects.toThrow(
    "modelUnavailable",
  )
  expect(m.settle).toHaveBeenCalledWith({
    workspaceId: "1",
    callId: "2",
    leaseId: "lease",
  })
  expect(m.generate).not.toHaveBeenCalled()
})
test("provider failure releases the durable lease", async () => {
  m.generate.mockRejectedValue(new Error("Provider failed"))
  await expect(generateIntelligenceCallSummary("1", "2")).rejects.toThrow(
    "Provider failed",
  )
  expect(m.settle).toHaveBeenCalledTimes(1)
  expect(m.notify).not.toHaveBeenCalled()
})
test("a stale source cannot publish the generated result", async () => {
  m.settle.mockResolvedValue(false)
  await expect(generateIntelligenceCallSummary("1", "2")).rejects.toThrow(
    "conflict",
  )
  expect(m.notify).not.toHaveBeenCalled()
})
test("invalid claim cannot invoke a model", async () => {
  m.claim.mockResolvedValue({})
  await expect(generateIntelligenceCallSummary("1", "2")).rejects.toThrow(
    "conflict",
  )
  expect(m.generate).not.toHaveBeenCalled()
})
