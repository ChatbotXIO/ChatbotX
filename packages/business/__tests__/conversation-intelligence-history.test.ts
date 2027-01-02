import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  episodes: vi.fn(),
  versions: vi.fn(),
  episode: vi.fn(),
  analysis: vi.fn(),
  settings: vi.fn(),
  saveSettings: vi.fn(),
  conversation: vi.fn(),
  source: vi.fn(),
  workspace: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  conversationIntelligenceRepository: {
    ...mocks,
    analysesById: async () => [await mocks.analysis()],
    locked: (_id: string, run: (tx: object) => unknown) => run({}),
  },
  customerIssueRepository: {},
}))
vi.mock("../src/conversation/service", () => ({
  conversationService: { findByOrFail: mocks.conversation },
}))
vi.mock("../src/message/service", () => ({
  messageService: {
    findManyForIntelligence: async () => [await mocks.source()].filter(Boolean),
  },
}))
vi.mock("../src/conversation-intelligence/authorization", () => ({
  manualIntelligenceAuthorized: vi.fn(),
}))
vi.mock("../src/contact-inbox/service", () => ({ contactInboxService: {} }))
vi.mock("../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: async () => ({ freezeReason: null }),
}))

import { conversationIntelligenceService as service } from "../src/conversation-intelligence/service"

const scope = { workspaceId: "1", conversationId: "2" }
const output = {
  title: "Delivery",
  summary: "Waiting for support",
  outcome: "WAITING_BUSINESS",
  priority: "HIGH",
  nextAction: null,
  refs: ["m1"],
  intents: [],
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.conversation.mockResolvedValue({
    id: "2",
    workspaceId: "1",
    assignedUserId: "5",
    assignedInboxTeamId: null,
  })
  mocks.episode.mockResolvedValue({
    id: "3",
    conversationId: "2",
    workspaceId: "1",
    sources: [],
  })
  mocks.analysis.mockResolvedValue({
    id: "4",
    episodeId: "3",
    output,
    sources: [],
  })
  mocks.workspace.mockResolvedValue({ id: "1", scheduledDeletionAt: null })
})
test("history uses a bounded cursor page and exposes only episode metadata", async () => {
  mocks.episodes.mockResolvedValue(
    Array.from({ length: 21 }, (_, i) => ({
      id: String(100 - i),
      startedAt: new Date(),
      closedAt: null,
      jobState: "completed",
      latestAnalysisId: "4",
      sources: ["private"],
    })),
  )
  const page = await service.history({ ...scope, before: "110" })
  expect(page.items).toHaveLength(20)
  expect(page.nextCursor).toBe("81")
  expect(page.items[0]).not.toHaveProperty("sources")
  expect(mocks.episodes).toHaveBeenCalledWith("1", "2", "110")
})
test("history refuses a conversation outside assigned scope before reading episodes", async () => {
  await expect(
    service.history({
      ...scope,
      scope: { chatScope: "assigned", userId: "9", teamIds: [] },
    }),
  ).rejects.toBeDefined()
  expect(mocks.episodes).not.toHaveBeenCalled()
})
test("version list requires the episode to belong to the requested conversation", async () => {
  mocks.episode.mockResolvedValue({ id: "3", conversationId: "99" })
  await expect(
    service.versions({ ...scope, episodeId: "3" }),
  ).rejects.toBeDefined()
  expect(mocks.versions).not.toHaveBeenCalled()
})
test("historical analysis is readable without being the latest pointer", async () => {
  const result = await service.analysis({ ...scope, analysisId: "4" })
  expect(result.id).toBe("4")
})
test("historical analysis fails closed when its source no longer exists", async () => {
  mocks.analysis.mockResolvedValue({
    id: "4",
    episodeId: "3",
    output,
    sources: [{ id: "9", createdAt: new Date().toISOString(), hash: "old" }],
  })
  mocks.source.mockResolvedValue(null)
  await expect(
    service.analysis({ ...scope, analysisId: "4" }),
  ).rejects.toMatchObject({ data: { reason: "sourceUnavailable" } })
  await expect(
    service.evidence({ ...scope, analysisId: "4", referenceId: "m1" }),
  ).rejects.toMatchObject({ code: "notFound" })
})
test("settings no-op preserves version while stale compare-and-set still conflicts", async () => {
  const settings = {
    id: "10",
    workspaceId: "1",
    version: 4,
    enabled: true,
    idleSeconds: 600,
    intents: [],
    orderedModels: [],
    reasoning: "low",
    activationVersion: 1,
  }
  mocks.settings.mockResolvedValue(settings)
  const input = {
    expectedVersion: 4,
    enabled: true,
    idleSeconds: 600,
    intents: [],
    orderedModels: [],
    reasoning: "low" as const,
  }
  expect(await service.updateSettings("1", input)).toBe(settings)
  expect(mocks.saveSettings).not.toHaveBeenCalled()
  await expect(
    service.updateSettings("1", { ...input, expectedVersion: 3 }),
  ).rejects.toMatchObject({ httpStatusCode: 409 })
})
