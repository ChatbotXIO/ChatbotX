import { ChatbotXException } from "@chatbotx.io/business/errors"
import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  reconcileStorage: vi.fn(),
  dueJobs: vi.fn(),
  claim: vi.fn(),
  context: vi.fn(),
  finish: vi.fn(),
  fail: vi.fn(),
  generate: vi.fn(),
  guard: vi.fn(),
  platformError: vi.fn(),
  nextDue: vi.fn(),
  futureJob: vi.fn(),
  releaseBusy: vi.fn(),
}))
vi.mock("@chatbotx.io/ai/conversation-intelligence", () => ({
  generateConversationAnalysis: mocks.generate,
}))
vi.mock("@chatbotx.io/business", () => ({
  conversationIntelligenceService: mocks,
  withBlockedOwnerGuard: mocks.guard,
}))
vi.mock("@chatbotx.io/business/ai-platform/client", () => ({
  isAiPlatformError: mocks.platformError,
}))
vi.mock("../src/lib/logger", () => ({ logger: { warn: vi.fn() } }))

import { handleAnalyzeConversation } from "../src/ai-agent/handlers/analyze-conversation"

const job = {
  workspaceId: "1",
  conversationId: "2",
  episodeId: "3",
  settingsVersion: 1,
  sourceRevision: 1,
  dueAt: new Date(0).toISOString(),
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.platformError.mockReturnValue(false)
  mocks.guard.mockImplementation((_id, run) => run())
  mocks.claim.mockResolvedValue({
    status: "claimed",
    episode: {},
    setting: {},
    lease: { attempt: 1 },
  })
  mocks.context.mockResolvedValue([{ text: "Help", sender: "contact" }])
  mocks.generate.mockResolvedValue({
    output: {},
    model: "test",
    usage: { inputTokens: 1, outputTokens: 2 },
  })
  mocks.finish.mockResolvedValue({ id: "4" })
  mocks.fail.mockResolvedValue(undefined)
  mocks.nextDue.mockResolvedValue([])
})
test("runs generation only for the authoritative claim and persists the result", async () => {
  await handleAnalyzeConversation(job)
  expect(mocks.generate).toHaveBeenCalledTimes(1)
  expect(mocks.finish).toHaveBeenCalledWith(
    job,
    { attempt: 1 },
    expect.objectContaining({ model: "test" }),
    {},
  )
  mocks.claim.mockResolvedValue({ status: "inactive" })
  await handleAnalyzeConversation(job)
  expect(mocks.generate).toHaveBeenCalledTimes(1)
})
test("does not call the model for a removed source", async () => {
  mocks.context.mockResolvedValue(null)
  await handleAnalyzeConversation(job)
  expect(mocks.generate).not.toHaveBeenCalled()
  expect(mocks.fail).toHaveBeenCalledWith(
    job,
    { attempt: 1 },
    "sourceUnavailable",
  )
})
test("persists provider failure before requesting retry", async () => {
  mocks.generate.mockRejectedValue(new Error("provider down"))
  await expect(handleAnalyzeConversation(job)).rejects.toThrow("providerError")
  expect(mocks.fail).toHaveBeenCalledWith(job, { attempt: 1 }, "providerError")
})
test("an occurrence limit stops retries after the first paid generation", async () => {
  const error = new ChatbotXException(
    "Limit reached",
    "conversationIntelligence",
    422,
  )
  error.data = { reason: "tooManyOccurrences" }
  mocks.finish.mockRejectedValueOnce(error)
  await handleAnalyzeConversation(job)
  expect(mocks.generate).toHaveBeenCalledTimes(1)
  expect(mocks.fail).toHaveBeenCalledWith(
    job,
    { attempt: 1 },
    "tooManyOccurrences",
  )
})
test("blocked workspace exits without retry or paid work", async () => {
  mocks.guard.mockResolvedValue(undefined)
  await handleAnalyzeConversation(job)
  expect(mocks.claim).not.toHaveBeenCalled()
  expect(mocks.generate).not.toHaveBeenCalled()
})

test("classifies exhausted credits without logging provider payloads", async () => {
  mocks.platformError.mockReturnValue(true)
  mocks.generate.mockRejectedValue({ reason: "creditsExhausted" })
  await expect(handleAnalyzeConversation(job)).rejects.toThrow("quotaExceeded")
  expect(mocks.fail).toHaveBeenCalledWith(job, { attempt: 1 }, "quotaExceeded")
})
test("changed settings refund the lease and hand off the slot without a provider failure", async () => {
  const error = new ChatbotXException(
    "Disabled",
    "conversationIntelligence",
    422,
  )
  error.data = { reason: "disabled" }
  mocks.generate.mockRejectedValueOnce(error)

  await handleAnalyzeConversation(job)

  expect(mocks.releaseBusy).toHaveBeenCalledExactlyOnceWith(job, { attempt: 1 })
  expect(mocks.fail).not.toHaveBeenCalled()
  expect(mocks.finish).not.toHaveBeenCalled()
  expect(mocks.nextDue).toHaveBeenCalledWith(job.workspaceId)
  expect(mocks.enqueue).not.toHaveBeenCalled()
})
test("classifies unavailable models for a translated status", async () => {
  const error = new ChatbotXException(
    "Unavailable",
    "conversationIntelligence",
    422,
  )
  error.data = { reason: "modelUnavailable" }
  mocks.generate.mockRejectedValue(error)
  await expect(handleAnalyzeConversation(job)).rejects.toThrow(
    "modelUnavailable",
  )
  expect(mocks.fail).toHaveBeenCalledWith(
    job,
    { attempt: 1 },
    "modelUnavailable",
  )
})

vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: {
    runExclusive: ({ fn }: { fn: () => Promise<void> }) => fn(),
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueConversationIntelligence: mocks.enqueue,
}))
test("a failed retention scan fails its own schedule run", async () => {
  const { reconcileConversationIntelligence } = await import(
    "../src/schedule/handlers/reconcile-conversation-intelligence"
  )
  mocks.reconcileStorage.mockRejectedValueOnce(new Error("offline"))
  await expect(reconcileConversationIntelligence()).rejects.toThrow("offline")
  expect(mocks.dueJobs).not.toHaveBeenCalled()
})
test("the minute dispatch enqueues other work after a queue failure", async () => {
  const { dispatchConversationIntelligence } = await import(
    "../src/schedule/handlers/reconcile-conversation-intelligence"
  )
  const other = { ...job, workspaceId: "9" }
  mocks.dueJobs.mockResolvedValue([job, other])
  mocks.enqueue.mockRejectedValueOnce(new Error("queue unavailable"))
  await expect(dispatchConversationIntelligence()).rejects.toThrow("incomplete")
  expect(mocks.enqueue).toHaveBeenLastCalledWith(other)
})
test("a finished or failed analysis hands its slot to the next due episodes", async () => {
  const next = { ...job, episodeId: "7" }
  mocks.nextDue.mockResolvedValue([next])
  await handleAnalyzeConversation(job)
  expect(mocks.nextDue).toHaveBeenCalledWith("1")
  expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith(next)

  mocks.enqueue.mockClear()
  mocks.generate.mockRejectedValue(new Error("provider down"))
  await expect(handleAnalyzeConversation(job)).rejects.toThrow("providerError")
  expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith(next)
})
test("a busy AI Platform refunds the lease and rethrows for deferral, without a hand-off", async () => {
  const busy = { reason: "platformBusy" }
  mocks.platformError.mockImplementation((error) => error === busy)
  mocks.generate.mockRejectedValue(busy)
  await expect(handleAnalyzeConversation(job)).rejects.toBe(busy)
  expect(mocks.releaseBusy).toHaveBeenCalledWith(job, { attempt: 1 })
  expect(mocks.fail).not.toHaveBeenCalled()
  expect(mocks.nextDue).not.toHaveBeenCalled()
})

test("a stale or early claim requeues once, while full slots wait for dispatch", async () => {
  const latest = { ...job, sourceRevision: 2 }
  mocks.claim
    .mockResolvedValueOnce({ status: "reschedule", job: latest })
    .mockResolvedValueOnce({ status: "slotsFull" })
  mocks.enqueue.mockRejectedValueOnce(new Error("Redis down"))
  await handleAnalyzeConversation(job)
  await handleAnalyzeConversation(job)
  expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith(latest)
  expect(mocks.fail).not.toHaveBeenCalled()
  expect(mocks.generate).not.toHaveBeenCalled()
  expect(mocks.nextDue).not.toHaveBeenCalled()
})
test.each([
  "finish",
  "providerError",
  "platformBusy",
])("refreshes a newer delayed revision after %s without retrying the obsolete lease", async (path) => {
  const latest = {
    ...job,
    sourceRevision: 2,
    dueAt: new Date(Date.now() + 480_000).toISOString(),
  }
  mocks.futureJob.mockResolvedValueOnce(latest)
  mocks.finish.mockResolvedValueOnce(null)
  if (path !== "finish") {
    mocks.generate.mockRejectedValueOnce({ reason: path })
    mocks.platformError.mockReturnValue(path === "platformBusy")
    mocks.releaseBusy.mockResolvedValueOnce("superseded")
    mocks.fail.mockResolvedValueOnce("superseded")
  }
  await handleAnalyzeConversation(job)
  expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith(latest)
})
