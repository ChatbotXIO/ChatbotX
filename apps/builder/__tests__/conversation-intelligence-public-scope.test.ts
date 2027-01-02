// @vitest-environment node
import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  settings: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  request: vi.fn(),
  evidence: vi.fn(),
  findings: vi.fn(),
}))
vi.mock("@chatbotx.io/business", async (original) => ({
  ...(await original<typeof import("@chatbotx.io/business")>()),
  isBillingEnabled: async () => true,
  intelligenceReports: { findings: mocks.findings },
  workspaceApiTokenService: { findWorkspaceByTokenHash: mocks.auth },
  mcpOAuthService: {
    resolvePrincipal: vi.fn().mockResolvedValue({ kind: "invalidToken" }),
  },
  isWorkspaceScheduledForDeletion: () => false,
  userQuotaService: {
    getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  },
  quotaEnforcementService: { isAtLimit: vi.fn().mockResolvedValue(false) },
}))
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: vi.fn(),
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "127.0.0.1",
}))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@/features/conversation-intelligence/lib/operations", () => ({
  getIntelligenceSettings: mocks.settings,
  listIntelligenceHistory: mocks.get,
  listIntelligenceVersions: mocks.get,
  getIntelligenceAnalysis: mocks.get,
  intelligenceCapabilities: () => ({
    canEdit: true,
    canVerify: true,
    canViewEvaluations: true,
  }),
  manualActor: () => "token:103",
  canManageIntelligence: () => true,
  getIntelligence: mocks.get,
  updateIntelligenceSettings: mocks.update,
  requestIntelligence: mocks.request,
  getEvidence: mocks.evidence,
  disableIntelligence: mocks.update,
  listModels: mocks.settings,
}))
const { call } = await import("@orpc/server")
const { conversationIntelligencePublicRouter: api } = await import(
  "@/features/conversation-intelligence/api/public"
)
const headers = new Headers({ Authorization: "Bearer cbx_ws_test" })
const caller = (scopes: string[], permission = "full") => ({
  workspace: { id: "101", ownerId: "102" },
  apiToken: { id: "103", scopes, permission },
})
beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue(caller(["inbox"]))
})
test("inbox token reads scoped results and evidence but cannot update settings", async () => {
  mocks.get.mockResolvedValue({
    enabled: true,
    settingsVersion: 1,
    canAnalyze: true,
    episode: null,
    analysis: null,
    stale: false,
    sourceUnavailable: false,
    preview: {
      included: 0,
      characters: 0,
      firstMessageAt: null,
      lastMessageAt: null,
      charge: "usageBased",
      blockedReason: "empty",
    },
  })
  mocks.evidence.mockResolvedValue({
    messageId: "105",
    createdAt: "2026-12-27",
    text: "Synthetic",
  })
  await call(api.get, { id: "104" }, { context: { headers } })
  expect(mocks.get).toHaveBeenCalledWith(
    expect.objectContaining({ workspace: { id: "101", ownerId: "102" } }),
    "104",
  )
  await call(
    api.getEvidence,
    { id: "104", analysisId: "106", referenceId: "m1" },
    { context: { headers } },
  )
  expect(mocks.evidence).toHaveBeenCalledTimes(1)
  await expect(
    call(
      api.updateSettings,
      {
        expectedVersion: 0,
        enabled: false,
        idleSeconds: 600,
        intents: [],
        orderedModels: [],
        reasoning: "low",
      },
      { context: { headers } },
    ),
  ).rejects.toMatchObject({ status: 403 })
  expect(mocks.update).not.toHaveBeenCalled()
})
test("settings scope cannot read conversation sources", async () => {
  mocks.auth.mockResolvedValue(caller(["settings"]))
  await expect(
    call(api.get, { id: "104" }, { context: { headers } }),
  ).rejects.toMatchObject({ status: 403 })
  mocks.settings.mockResolvedValue({
    enabled: false,
    enabledAt: null,
    activationVersion: 0,
    version: 0,
    idleSeconds: 600,
    intents: [],
    intentDefaultsVersion: 1,
    orderedModels: [],
    reasoning: "low",
    canManage: true,
  })
  await call(api.getSettings, undefined, { context: { headers } })
  expect(mocks.settings).toHaveBeenCalledTimes(1)
})
test("read-only inbox credentials cannot start a paid analysis", async () => {
  mocks.auth.mockResolvedValue(caller(["inbox"], "read_only"))
  await expect(
    call(
      api.analyze,
      {
        id: "104",
        episodeId: "107",
        expectedSourceRevision: 1,
        expectedSettingsVersion: 1,
      },
      { context: { headers } },
    ),
  ).rejects.toMatchObject({ status: 403 })
  expect(mocks.request).not.toHaveBeenCalled()
})
test("POST analyze returns the shared operation's disposition", async () => {
  const result = {
    disposition: "reused",
    analysisId: "108",
    job: {
      conversationId: "104",
      episodeId: "107",
      sourceRevision: 1,
      settingsVersion: 1,
      dueAt: new Date().toISOString(),
    },
  }
  mocks.request.mockResolvedValue(result)
  expect(
    await call(
      api.analyze,
      {
        id: "104",
        episodeId: "107",
        expectedSourceRevision: 1,
        expectedSettingsVersion: 1,
      },
      { context: { headers } },
    ),
  ).toEqual(result)
})
test("declared domain reasons survive oRPC serialization", async () => {
  const { intelligenceException } = await import("@chatbotx.io/business")
  mocks.request.mockRejectedValue(intelligenceException("modelUnavailable"))
  await expect(
    call(
      api.analyze,
      {
        id: "104",
        episodeId: "107",
        expectedSourceRevision: 1,
        expectedSettingsVersion: 1,
      },
      { context: { headers } },
    ),
  ).rejects.toMatchObject({ status: 422, data: { reason: "modelUnavailable" } })
})

test("history and issues require Inbox scope; reports require Analytics scope", async () => {
  mocks.auth.mockResolvedValue(caller(["settings"]))
  await expect(
    call(api.listHistory, { id: "104" }, { context: { headers } }),
  ).rejects.toMatchObject({ status: 403 })
  await expect(
    call(api.listIssues, { id: "104" }, { context: { headers } }),
  ).rejects.toMatchObject({ status: 403 })
  mocks.auth.mockResolvedValue(caller(["inbox"]))
  await expect(
    call(
      api.getReports,
      { from: new Date("2026-12-01"), to: new Date("2026-12-08") },
      { context: { headers } },
    ),
  ).rejects.toMatchObject({ status: 403 })
})

test("B4 pages require analytics and use the token workspace and validated cursor", async () => {
  const input = {
    from: new Date("2026-12-01"),
    to: new Date("2026-12-08"),
    limit: 10,
    cursor: "123:45:1",
  }
  const context = { headers }
  await expect(
    call(api.listFindings, input, { context }),
  ).rejects.toMatchObject({ status: 403 })
  expect(mocks.findings).not.toHaveBeenCalled()
  mocks.auth.mockResolvedValue(caller(["analytics"], "read_only"))
  const page = {
    rows: [
      {
        rowId: "10:2",
        label: "Reason",
        value: 1,
        series: null,
        conversationId: "9",
      },
    ],
    nextCursor: "123:10:2",
  }
  mocks.findings.mockResolvedValue(page)
  await expect(call(api.listFindings, input, { context })).resolves.toEqual(
    page,
  )
  expect(mocks.findings).toHaveBeenCalledWith(
    expect.objectContaining({ ...input, workspaceId: "101" }),
  )
  await expect(
    call(api.listFindings, { ...input, limit: 51 }, { context }),
  ).rejects.toMatchObject({ status: 422 })
})
