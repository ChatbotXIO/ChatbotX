import { beforeEach, expect, test, vi } from "vitest"

const acceptStored = vi.hoisted(() => vi.fn())
const enqueueAnalysis = vi.hoisted(() => vi.fn())

vi.mock("@chatbotx.io/business", () => ({
  conversationIntelligenceService: { acceptStored },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueConversationIntelligence: enqueueAnalysis,
}))

const { handleAcceptIntelligence } = await import(
  "../src/ai-agent/handlers/accept-intelligence"
)

const ref = {
  workspaceId: "1",
  messageId: "10",
  createdAt: "2026-12-01T01:00:00.000Z",
}

beforeEach(() => {
  vi.resetAllMocks()
})

test("enqueues the analysis the retried acceptance produced", async () => {
  const job = { workspaceId: "1", episodeId: "3" }
  acceptStored.mockResolvedValue(job)
  await handleAcceptIntelligence(ref)
  expect(acceptStored).toHaveBeenCalledExactlyOnceWith(ref)
  expect(enqueueAnalysis).toHaveBeenCalledExactlyOnceWith(job)
})

test("enqueues nothing when the message is already accepted or gone", async () => {
  acceptStored.mockResolvedValue(null)
  await handleAcceptIntelligence(ref)
  expect(enqueueAnalysis).not.toHaveBeenCalled()
})

test("lets an acceptance error reach BullMQ so the job retries", async () => {
  acceptStored.mockRejectedValue(new Error("lock timeout"))
  await expect(handleAcceptIntelligence(ref)).rejects.toThrow("lock timeout")
})
