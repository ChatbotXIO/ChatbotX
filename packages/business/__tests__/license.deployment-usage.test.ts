import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  license: {
    state: "valid",
    licenseId: "lic-1" as string | null,
    limits: {} as Record<string, number | null>,
    limitPolicies: null as unknown,
  },
  live: {
    workspaces: 0,
    channels: 0,
    teamMembers: 0,
    contacts: 0,
    mac: 0,
    botMessages: 0,
    monthlyBotMessages: 0,
  } as Record<string, number> | null,
  listPeriods: vi.fn(async () => [] as unknown[]),
  settings: new Map<string, string>(),
}))

vi.mock("../src/enterprise/license/service", () => ({
  getLicense: async () => mocks.license,
  isLicenseEntitled: (s: string) => s === "valid" || s === "grace",
}))
vi.mock("../src/enterprise/license/deployment-quota.service", () => ({
  deploymentQuotaService: { getLiveUsage: async () => mocks.live },
}))
vi.mock("@chatbotx.io/database/repositories/deployment-quota", () => ({
  deploymentQuotaRepository: { listPeriods: mocks.listPeriods },
}))
vi.mock("@chatbotx.io/database/repositories/instance-setting", () => ({
  instanceSettingRepository: {
    get: async (key: string) => mocks.settings.get(key) ?? null,
    set: (key: string, value: string) => {
      mocks.settings.set(key, value)
      return Promise.resolve()
    },
  },
}))

const {
  getDeploymentLimitRows,
  getDeploymentUsage,
  getLastLicenseRefresh,
  recordLicenseRefresh,
} = await import("../src/enterprise/license/deployment-usage")

beforeEach(() => {
  vi.clearAllMocks()
  mocks.license = {
    state: "valid",
    licenseId: "lic-1",
    limits: { maxWorkspaces: 2, maxMonthlyActiveContacts: 100 },
    limitPolicies: null,
  }
  mocks.live = {
    workspaces: 2,
    channels: 0,
    // The count the quota sync grounded: no fresh count per read.
    teamMembers: 3,
    contacts: 0,
    mac: 120,
    botMessages: 0,
    monthlyBotMessages: 0,
  }
})

describe("getDeploymentLimitRows", () => {
  const row = async (key: string) =>
    (await getDeploymentLimitRows()).find((r) => r.key === key)

  test("a valid license enforces its limits", async () => {
    await expect(row("maxWorkspaces")).resolves.toMatchObject({
      enforced: true,
      limit: 2,
      used: 2,
      health: "blocked",
    })
  })

  test("an expired license shows its signed limits as not enforced, never blocked", async () => {
    mocks.license.state = "expired"

    await expect(row("maxWorkspaces")).resolves.toMatchObject({
      enforced: false,
      limit: 2,
      hardCeiling: 2,
      used: 2,
      health: "warn",
    })
    await expect(row("maxMonthlyActiveContacts")).resolves.toMatchObject({
      enforced: false,
      limit: 100,
      used: 120,
      health: "warn",
    })
  })

  test.each([
    "missing",
    "invalid",
  ])("a %s license has no limits", async (state) => {
    mocks.license.state = state
    await expect(row("maxWorkspaces")).resolves.toMatchObject({
      enforced: false,
      limit: null,
      health: "unlimited",
    })
  })
})

describe("getDeploymentUsage", () => {
  test("carries the current license's reported periods (13 months)", async () => {
    mocks.listPeriods.mockResolvedValue([
      {
        licenseId: "lic-1",
        periodStart: new Date("2026-11-01T00:00:00.000Z"),
        periodEnd: new Date("2026-12-01T00:00:00.000Z"),
        observedAt: new Date("2026-11-30T23:00:00.000Z"),
        workspacesPeak: 2,
        channelsPeak: 1,
        teamMembersPeak: 3,
        macUsed: 40,
        monthlyBotMessagesUsed: 5,
        botMessagesUsed: 70,
      },
    ])

    const usage = await getDeploymentUsage()

    const [licenseId, since] = mocks.listPeriods.mock.calls[0] as unknown as [
      string,
      Date,
    ]
    expect(licenseId).toBe("lic-1")
    const now = new Date()
    expect(since.toISOString()).toBe(
      new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 12, 1),
      ).toISOString(),
    )
    expect(usage?.metrics).toMatchObject({ workspaces: 2, teamMembers: 3 })
    expect(usage?.periods).toEqual([
      {
        periodStart: "2026-11-01T00:00:00.000Z",
        periodEnd: "2026-12-01T00:00:00.000Z",
        observedAt: "2026-11-30T23:00:00.000Z",
        workspacesPeak: 2,
        channelsPeak: 1,
        teamMembersPeak: 3,
        macUsed: 40,
        monthlyBotMessagesUsed: 5,
        botMessagesUsed: 70,
      },
    ])
  })

  test("no periods without a readable license id", async () => {
    mocks.license.licenseId = null
    const usage = await getDeploymentUsage()
    expect(usage?.periods).toEqual([])
    expect(mocks.listPeriods).not.toHaveBeenCalled()
  })

  test("null outside the enterprise edition", async () => {
    mocks.live = null
    await expect(getDeploymentUsage()).resolves.toBeNull()
  })
})

describe("recordLicenseRefresh", () => {
  beforeEach(() => {
    mocks.settings.clear()
  })

  test("a failure keeps the last success time; a success moves it", async () => {
    const t0 = new Date("2026-12-01T00:00:00.000Z")
    const t1 = new Date("2026-12-02T00:00:00.000Z")
    const t2 = new Date("2026-12-03T00:00:00.000Z")

    await recordLicenseRefresh("failed:requestFailed", t0)
    expect(await getLastLicenseRefresh()).toMatchObject({ lastSuccessAt: null })

    await recordLicenseRefresh("unchanged", t1)
    await recordLicenseRefresh("failed:http_500", t2)
    expect(await getLastLicenseRefresh()).toEqual({
      at: t2.toISOString(),
      outcome: "failed:http_500",
      lastSuccessAt: t1.toISOString(),
    })
  })

  test("a corrupt record reads as a failed refresh and keeps its last success time", async () => {
    const t0 = new Date("2026-12-04T00:00:00.000Z")
    mocks.settings.set(
      "license.lastRefresh",
      '{"at":"2026-12-02T00:00:00.000Z","lastSuccessAt":"2026-12-01T00:00:00.000Z",',
    )

    expect(await getLastLicenseRefresh()).toEqual({
      at: expect.any(String),
      outcome: "failed:unreadable",
      lastSuccessAt: "2026-12-01T00:00:00.000Z",
    })

    await recordLicenseRefresh("failed:requestFailed", t0)
    expect(await getLastLicenseRefresh()).toEqual({
      at: t0.toISOString(),
      outcome: "failed:requestFailed",
      lastSuccessAt: "2026-12-01T00:00:00.000Z",
    })
  })
})
