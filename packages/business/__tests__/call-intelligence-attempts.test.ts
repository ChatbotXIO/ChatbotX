import { beforeEach, expect, test, vi } from "vitest"

const r = vi.hoisted(() => ({
  call: vi.fn(),
  workspace: vi.fn(),
  sourceAvailable: vi.fn(),
  settings: vi.fn(),
  updateCall: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  conversationIntelligenceRepository: {
    ...r,
    locked: (_id: string, callback: (tx: object) => unknown) => callback({}),
  },
}))
vi.mock("../src/conversation-intelligence/service", async () => {
  const { intelligenceException } = await import(
    "../src/conversation-intelligence/exception"
  )
  return {
    conversationIntelligenceService: { assertWritable: vi.fn() },
    intelligenceException,
  }
})

import { hashSourceText } from "../src/translation/source-hash"
import { callIntelligenceService } from "../src/whatsapp-call/call-intelligence-service"

const transcript = "Customer asked for a refund."
let generation: Record<string, unknown> | null

beforeEach(() => {
  vi.resetAllMocks()
  generation = null
  r.workspace.mockResolvedValue({ id: "1", scheduledDeletionAt: null })
  r.sourceAvailable.mockResolvedValue(true)
  r.settings.mockResolvedValue({ version: 1 })
  r.call.mockImplementation(async () => ({
    id: "9",
    inboxId: "8",
    transcript,
    transcriptSegments: null,
    aiSummary: generation?.completedVersion ? { summary: "Done" } : null,
    aiSummaryGeneration: generation,
  }))
  r.updateCall.mockImplementation((_ws, _id, patch) => {
    generation = patch.aiSummaryGeneration
    return Promise.resolve()
  })
})

const previous = async (patch: Record<string, unknown>) => {
  generation = {
    sourceHash: await hashSourceText(transcript),
    settingsVersion: 1,
    attempts: 3,
    leaseId: null,
    leaseUntil: null,
    completedVersion: null,
    ...patch,
  }
}

test("three failures of one transcript under one settings version exhaust the budget", async () => {
  await previous({ attempts: 3 })
  await expect(callIntelligenceService.claim("1", "9")).rejects.toMatchObject({
    data: { reason: "attemptBudgetExhausted" },
  })
})

test("failures under the same settings keep counting", async () => {
  await previous({ attempts: 1 })
  const claim = await callIntelligenceService.claim("1", "9")
  expect(claim.lease?.attempts).toBe(2)
})

test("a completed run gives a regeneration after a settings change a fresh budget", async () => {
  await previous({ attempts: 3, completedVersion: 1 })
  r.settings.mockResolvedValue({ version: 2 })
  const claim = await callIntelligenceService.claim("1", "9")
  expect(claim.lease?.attempts).toBe(1)
})

test("a settings change after three failures starts a fresh budget", async () => {
  await previous({ attempts: 3 })
  r.settings.mockResolvedValue({ version: 2 })
  const claim = await callIntelligenceService.claim("1", "9")
  expect(claim.lease?.attempts).toBe(1)
})

test("a changed transcript starts a fresh budget", async () => {
  await previous({ attempts: 3, sourceHash: "other" })
  const claim = await callIntelligenceService.claim("1", "9")
  expect(claim.lease?.attempts).toBe(1)
})
