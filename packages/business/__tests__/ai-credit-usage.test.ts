import { beforeEach, describe, expect, test, vi } from "vitest"

const { repository, quota, users, tenants, workspace } = vi.hoisted(() => ({
  repository: {
    list: vi.fn(),
    detail: vi.fn(),
    overview: vi.fn(),
    listWorkspaces: vi.fn(),
  },
  quota: { getAiCredits: vi.fn() },
  users: { findById: vi.fn() },
  tenants: { findByOwner: vi.fn() },
  workspace: { findById: vi.fn() },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  customerAiUsageRepository: repository,
  userQuotaRepository: quota,
  userRepository: users,
  tenantRepository: tenants,
}))
vi.mock("../src/workspace/service", () => ({ workspaceService: workspace }))
const {
  aiCreditUsageService: service,
  aiCreditCsvCell,
  aiCreditUsageWindow,
} = await import("../src/ai-platform/customer-usage-service")
const secretFields = /secret|markup|pricing|providerOutcome/
const personal = { kind: "personal" as const, userId: "11", tenantId: "1" }
const scoped = {
  kind: "workspace" as const,
  workspaceId: "21",
  ownerId: "11",
  tenantId: "1",
}
const query = { from: "2026-12-01", to: "2026-12-26" }
const row = {
  callId: "call-a",
  workspaceId: "21",
  workspaceName: null,
  feature: "chat",
  status: "settled",
  free: false,
  creditsCharged: "0.123",
  createdAt: new Date("2026-12-02T00:00:00.001Z"),
  completedAt: new Date("2026-12-02T00:00:01Z"),
  costMicroUsd: "secret-cost",
  markupBps: 3000,
  pricing: {},
  providerOutcome: "secret-diagnostic",
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-26T10:00:00Z"))
  users.findById.mockResolvedValue({ id: "11", tenantId: "1" })
  tenants.findByOwner.mockResolvedValue(undefined)
  workspace.findById.mockResolvedValue({
    id: "21",
    ownerId: "11",
    tenantId: "1",
    aiPlatformEnabled: false,
  })
  repository.list.mockResolvedValue([row])
  repository.detail.mockResolvedValue(row)
  quota.getAiCredits.mockResolvedValue({
    limit: "10.000001",
    used: "10.125001",
    remaining: "-0.125000",
  })
})

describe("customer AI credit reports", () => {
  test("workspace choices ignore report filters, stay scoped and page within retention", async () => {
    repository.listWorkspaces.mockResolvedValue(
      Array.from({ length: 51 }, (_, i) => ({
        workspaceId: String(i + 1),
        workspaceName: i ? null : "Owned",
        privateField: "secret",
      })),
    )
    const input = {
      search: " Owned ",
      cursor: "3",
      filterWorkspaceId: "9",
      feature: "chat",
      ownerId: "12",
      tenantId: "8",
      from: "1900-01-01",
    }
    const result = await service.listWorkspaces(personal, input)
    expect(repository.listWorkspaces).toHaveBeenCalledWith(
      { ownerId: "11", tenantId: "1", from: "2025-11-22", to: "2026-12-26" },
      { search: "Owned", cursor: "3" },
      51,
    )
    expect(result.rows).toHaveLength(50)
    expect(result.nextCursor).toBe("50")
    expect(result.rows[0]).toEqual({ workspaceId: "1", workspaceName: "Owned" })
    expect(result.rows[1].workspaceName).toBeNull()
    await expect(
      service.listWorkspaces({ ...personal, tenantId: "9" }, {}),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    await expect(
      service.listWorkspaces(personal, { cursor: "invalid" }),
    ).rejects.toThrow()
  })
  test("personal payer scope is independent of membership, retains old workspace IDs and masks metadata", async () => {
    const result = await service.listTransactions(personal, query)
    expect(repository.list).toHaveBeenCalledWith(
      { ...query, tenantId: "1", ownerId: "11" },
      51,
      undefined,
    )
    expect(workspace.findById).not.toHaveBeenCalled()
    expect(result.rows[0]).toEqual({
      callId: "call-a",
      workspaceId: "21",
      workspaceName: null,
      feature: "chat",
      status: "settled",
      free: false,
      creditsCharged: "0.123",
      createdAt: "2026-12-02T00:00:00.001Z",
      completedAt: "2026-12-02T00:00:01.000Z",
    })
  })
  test("all operations reject a foreign tenant", async () => {
    const scope = { ...personal, tenantId: "9" }
    await expect(service.getBalance(scope)).rejects.toMatchObject({
      httpStatusCode: 403,
    })
    await expect(service.getOverview(scope, query)).rejects.toMatchObject({
      httpStatusCode: 403,
    })
    await expect(service.listTransactions(scope, query)).rejects.toMatchObject({
      httpStatusCode: 403,
    })
    await expect(
      service.getTransaction(scope, { ...query, callId: "call-a" }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    await expect(
      service.exportTransactions(scope, query),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(repository.list).not.toHaveBeenCalled()
  })
  test("allows an authenticated reseller's own host without aiResale", async () => {
    tenants.findByOwner.mockResolvedValue({ id: "9" })
    await service.listTransactions({ ...personal, tenantId: "9" }, query)
    expect(repository.list).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "9", ownerId: "11" }),
      51,
      undefined,
    )
  })
  test.each([
    "getBalance",
    "listWorkspaces",
    "getOverview",
    "listTransactions",
    "getTransaction",
    "exportTransactions",
  ] as const)("%s refuses a removed workspace scope before reading data", async (method) => {
    await expect(
      service[method](scoped as never, { ...query, callId: "call-a" }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(users.findById).not.toHaveBeenCalled()
    expect(workspace.findById).not.toHaveBeenCalled()
    expect(repository.list).not.toHaveBeenCalled()
    expect(repository.overview).not.toHaveBeenCalled()
  })
  test("balance preserves exact quota decimals and negative remaining without reading history", async () => {
    expect(await service.getBalance(personal)).toEqual({
      limit: "10.000001",
      used: "10.125001",
      remaining: "-0.125000",
    })
    quota.getAiCredits.mockResolvedValue(undefined)
    expect(await service.getBalance(personal)).toBeNull()
    expect(repository.list).not.toHaveBeenCalled()
  })
  test("pending has null fee; settled zero remains zero", async () => {
    repository.list.mockResolvedValue([
      { ...row, status: "pending", creditsCharged: null },
      { ...row, callId: "free", free: true, creditsCharged: "0.000" },
    ])
    const result = await service.listTransactions(personal, query)
    expect(result.rows.map((r) => r.creditsCharged)).toEqual([null, "0.000"])
  })
  test("a modified cursor never replaces caller scope and roundtrips millisecond ties", async () => {
    repository.list.mockResolvedValue(
      Array.from({ length: 51 }, (_, i) => ({ ...row, callId: `call-${i}` })),
    )
    const page = await service.listTransactions(personal, query)
    expect(page.rows).toHaveLength(50)
    await service.listTransactions(personal, {
      ...query,
      cursor: page.nextCursor ?? undefined,
    })
    expect(repository.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ ownerId: "11", tenantId: "1" }),
      51,
      { createdAt: row.createdAt.toISOString(), callId: "call-49" },
    )
    await expect(
      service.listTransactions(personal, { ...query, cursor: "broken" }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
  })
  test("date window rejects impossible, future, reversed and expired dates", async () => {
    for (const dates of [
      { from: "2026-02-30", to: query.to },
      { from: query.from, to: "2026-12-27" },
      { from: "2025-01-01", to: query.to },
      { from: query.to, to: query.from },
    ]) {
      await expect(service.getOverview(personal, dates)).rejects.toBeDefined()
    }
    expect(aiCreditUsageWindow()).toEqual({
      today: "2026-12-26",
      earliestDate: "2025-11-22",
    })
    expect(repository.overview).not.toHaveBeenCalled()
  })
  test("overview preserves SQL numeric sums and marks unknown pre-rollout coverage", async () => {
    const aggregate = {
      total: { creditsCharged: "0.300" },
      days: [{ day: "2026-12-01", creditsCharged: "0.300" }],
      allocations: [
        { workspaceId: "old", workspaceName: null, creditsCharged: "0.300" },
      ],
      features: [],
    }
    repository.overview.mockResolvedValue(aggregate)
    expect(await service.getOverview(personal, query)).toEqual({
      ...aggregate,
      coverage: {
        retentionDays: 400,
        earliestDate: "2025-11-22",
        completeSince: null,
        timezone: "UTC",
      },
    })
  })
  test("CSV uses all filtered rows, UTC, exact fees and no internal diagnostics", async () => {
    repository.list.mockResolvedValue([
      { ...row, workspaceName: ' =SUM(1,2)"' },
      { ...row, callId: "pending", status: "pending", creditsCharged: null },
    ])
    const result = await service.exportTransactions(personal, {
      ...query,
      feature: "chat",
    })
    expect(repository.list).toHaveBeenCalledWith(
      expect.objectContaining({
        ...query,
        feature: "chat",
        ownerId: "11",
        tenantId: "1",
      }),
      5001,
    )
    expect(result.csv).toContain('"\' =SUM(1,2)"""')
    expect(result.csv).toContain('"0.123"')
    expect(result.csv).toContain("2026-12-02T00:00:00.001Z")
    expect(result.csv).not.toMatch(secretFields)
    expect(result.rows).toBe(2)
  })
  test("export refuses excess rows or dates instead of silently truncating", async () => {
    await expect(
      service.exportTransactions(personal, {
        from: "2026-11-01",
        to: query.to,
      }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    repository.list.mockResolvedValue(Array.from({ length: 5001 }, () => row))
    await expect(
      service.exportTransactions(personal, query),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
  })
  test.each([
    "=1",
    "+1",
    "-1",
    "@cmd",
    " \t=1",
    "\tfoo",
    "\nfoo",
  ])("neutralizes spreadsheet formula prefix %s", (value) => {
    expect(aiCreditCsvCell(value)).toBe(`"'${value}"`)
  })
})
