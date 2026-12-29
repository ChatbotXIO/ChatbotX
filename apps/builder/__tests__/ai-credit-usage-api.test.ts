// @vitest-environment node
import { call, createRouterClient } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  service: {
    getBalance: vi.fn(),
    listWorkspaces: vi.fn(),
    getOverview: vi.fn(),
    listTransactions: vi.fn(),
    getTransaction: vi.fn(),
    exportTransactions: vi.fn(),
  },
  findToken: vi.fn(),
  findAccountToken: vi.fn(),
  getSession: vi.fn(),
  resolveAccess: vi.fn(),
  findMembership: vi.fn(),
}))
vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  workspaceApiTokenService: { findWorkspaceByTokenHash: mocks.findToken },
  accountApiTokenService: {
    findByTokenHash: mocks.findAccountToken,
    touchLastUsed: async () => undefined,
  },
  userService: { findById: async () => ({ id: "11", tenantId: "1" }) },
  isWorkspaceScheduledForDeletion: () => false,
  workspaceMemberService: { findMembership: mocks.findMembership },
  resolveWorkspaceAccess: mocks.resolveAccess,
  isBillingEnabled: async () => true,
  userQuotaService: {
    getAccessState: async () => ({ blocked: true, reason: "trialExpired" }),
  },
  quotaEnforcementService: { isAtLimit: async () => false },
}))
vi.mock("@chatbotx.io/business/ai-platform", () => ({
  aiCreditUsageService: mocks.service,
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  withAuditContext: async (_context: unknown, fn: () => Promise<unknown>) =>
    await fn(),
}))
vi.mock("@/lib/auth/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
}))
vi.mock("@/lib/tenant/request-tenant", () => ({
  resolveRequestTenantId: async () => "1",
  canOpenWorkspaceOnHost: ({
    workspaceTenantId,
  }: {
    workspaceTenantId: string
  }) => workspaceTenantId === "1",
  isWorkspaceVisibleOnHost: (id: string) => id === "1",
}))
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: async () => undefined,
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "127.0.0.1",
}))
vi.mock("@/env", () => ({ isCloud: () => true }))

const { accountAiCreditUsagePublicRouter: accountAPI } = await import(
  "@/features/ai-credit-usage/api/public"
)
const { aiCreditUsageAPI: sessionAPI } = await import(
  "@/features/ai-credit-usage/api"
)
const workspace = {
  id: "21",
  ownerId: "12",
  tenantId: "1",
  aiPlatformEnabled: false,
}
const filters = { from: "2026-12-01", to: "2026-12-26" }
const context = (token?: string) => ({
  context: {
    headers: new Headers(token ? { Authorization: `Bearer ${token}` } : {}),
    resHeaders: new Headers(),
  },
})
const totals = {
  creditsCharged: "0.300",
  calls: 3,
  settled: 2,
  pending: 1,
  failed: 0,
  freeCalls: 0,
}
const balance = {
  limit: "3.000001",
  used: "0.300001",
  remaining: "2.700000",
  monthly: { limit: "2.000000", used: "0.200000", remaining: "1.800000" },
  lifetime: { limit: "1.000001", used: "0.100001", remaining: "0.900000" },
}
const overview = {
  total: totals,
  days: [],
  allocations: [],
  features: [],
  coverage: {
    retentionDays: 400,
    earliestDate: "2025-11-22",
    completeSince: null,
    timezone: "UTC",
  },
}
const operations = [
  "getOverview",
  "listTransactions",
  "getTransaction",
  "exportTransactions",
] as const
beforeEach(() => {
  vi.clearAllMocks()
  mocks.findToken.mockResolvedValue({
    workspace,
    apiToken: { id: "token", permission: "read_only", scopes: ["analytics"] },
  })
  mocks.findAccountToken.mockResolvedValue({
    id: "account-token",
    userId: "11",
    permission: "read_only",
    scopes: ["ai_credit_usage"],
    expiresAt: null,
  })
  mocks.getSession.mockResolvedValue({
    session: { id: "session" },
    user: { id: "11", mustChangePassword: false },
  })
  mocks.resolveAccess.mockResolvedValue({
    workspace,
    member: { permissions: { analytics: true } },
    isSupportSession: false,
  })
  mocks.service.getBalance.mockResolvedValue(balance)
  mocks.service.listWorkspaces.mockResolvedValue({
    rows: [{ workspaceId: "21", workspaceName: null }],
    nextCursor: null,
  })
  mocks.service.getOverview.mockResolvedValue(overview)
  mocks.service.listTransactions.mockResolvedValue({
    rows: [],
    nextCursor: null,
  })
  mocks.service.getTransaction.mockResolvedValue(null)
  mocks.service.exportTransactions.mockResolvedValue({
    csv: "call_id\r\n",
    rows: 0,
    filename: "ai-credit.csv",
  })
})

describe("AI credit API authorization", () => {
  test.each([
    "getBalance",
    "listWorkspaces",
    ...operations,
  ] as const)("account %s rejects workspace tokens", async (method) => {
    await expect(
      createRouterClient(accountAPI, context("cbx_ws_fixture"))[method]({
        ...filters,
        callId: "call",
      }),
    ).rejects.toMatchObject({ status: 401 })
    expect(mocks.service[method]).not.toHaveBeenCalled()
  })
  test.each([
    "getBalance",
    "listWorkspaces",
    ...operations,
  ] as const)("account %s requires the explicit personal scope", async (method) => {
    await createRouterClient(accountAPI, context("cbx_acc_fixture"))[method]({
      ...filters,
      callId: "call",
    })
    expect(mocks.service[method].mock.calls[0][0]).toEqual({
      kind: "personal",
      userId: "11",
      tenantId: "1",
    })
    mocks.findAccountToken.mockResolvedValue({
      id: "token",
      userId: "11",
      permission: "full",
      scopes: ["workspace_data"],
      expiresAt: null,
    })
    await expect(
      createRouterClient(accountAPI, context("cbx_acc_fixture"))[method]({
        ...filters,
        callId: "call",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })
  test("session and account workspace choices share personal scope without report filters", async () => {
    const input = {
      search: "ws",
      cursor: "20",
      ownerId: "12",
      tenantId: "9",
      filterWorkspaceId: "21",
    }
    await call(sessionAPI.listWorkspaces, input, context())
    await createRouterClient(
      accountAPI,
      context("cbx_acc_fixture"),
    ).listWorkspaces(input)
    expect(mocks.service.listWorkspaces).toHaveBeenCalledTimes(2)
    for (const call of mocks.service.listWorkspaces.mock.calls) {
      expect(call).toEqual([
        { kind: "personal", userId: "11", tenantId: "1" },
        { search: "ws", cursor: "20" },
      ])
    }
  })
  test("a user who is a member here can still read their own balance and report", async () => {
    await call(sessionAPI.getBalance, {}, context())
    const tamperedInput = { ...filters, ownerId: "12", tenantId: "9" }
    await call(sessionAPI.getOverview, tamperedInput, context())
    expect(mocks.service.getBalance).toHaveBeenCalledWith({
      kind: "personal",
      userId: "11",
      tenantId: "1",
    })
    expect(mocks.service.getOverview).toHaveBeenCalledWith(
      { kind: "personal", userId: "11", tenantId: "1" },
      filters,
    )
    expect(mocks.resolveAccess).not.toHaveBeenCalled()
  })
  test("the balance keeps its totals and returns the monthly and lifetime parts", async () => {
    await expect(call(sessionAPI.getBalance, {}, context())).resolves.toEqual(
      balance,
    )
    await expect(
      createRouterClient(accountAPI, context("cbx_acc_fixture")).getBalance(),
    ).resolves.toEqual(balance)
  })
  test("session reporting exposes only personal account operations", () => {
    expect(Object.keys(sessionAPI).sort()).toEqual(
      ["getBalance", "listWorkspaces", ...operations].sort(),
    )
  })
  test("session auth cannot be replaced by a workspace bearer", async () => {
    mocks.getSession.mockResolvedValue(null)
    await expect(
      call(sessionAPI.getOverview, filters, context("cbx_ws_fixture")),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })
})
