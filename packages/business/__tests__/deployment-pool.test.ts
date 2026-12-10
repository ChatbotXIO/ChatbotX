import { beforeEach, describe, expect, test, vi } from "vitest"

const license = vi.hoisted(() => ({
  current: {
    state: "valid",
    limits: {} as Record<string, number | null>,
    limitPolicies: null as unknown,
  },
}))

vi.mock("../src/enterprise/license/service", () => ({
  getLicense: async () => license.current,
  isLicenseEntitled: (state: string) => state === "valid" || state === "grace",
}))
vi.mock("@chatbotx.io/database/repositories/user", () => ({
  userRepository: {},
}))
vi.mock("@chatbotx.io/database/repositories/instance-setting", () => ({
  instanceSettingRepository: {},
}))
vi.mock("../src/keys", () => ({ isEnterprise: () => true }))
vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))

const { overlayLicenseLimits } = await import(
  "../src/enterprise/license/deployment-pool"
)

const POOL = "pool"

beforeEach(() => {
  license.current = { state: "valid", limits: {}, limitPolicies: null }
})

describe("overlayLicenseLimits", () => {
  test("gate = hard ceiling; stored limit columns are ignored (tamper-proof)", async () => {
    license.current.limits = {
      maxWorkspaces: 2,
      maxMonthlyActiveContacts: 100,
    }
    const tampered = {
      userId: POOL,
      workspacesLimit: 9999,
      macLimit: 9999,
      workspacesUsed: 1,
    } as never

    const row = (await overlayLicenseLimits(tampered, POOL)) as Record<
      string,
      unknown
    >

    expect(row.workspacesLimit).toBe(2)
    expect(row.macLimit).toBe(110)
    expect(row.workspacesUsed).toBe(1)
    expect(row.channelsLimit).toBeNull()
  })

  test("a missing row is overlaid too", async () => {
    license.current.limits = { maxChannels: 3 }
    const row = (await overlayLicenseLimits(null, POOL)) as Record<
      string,
      unknown
    >
    expect(row.channelsLimit).toBe(3)
  })

  test("a missing row has zero usage, so a fresh install still has capacity", async () => {
    license.current.limits = { maxWorkspaces: 1 }
    const row = (await overlayLicenseLimits(null, POOL)) as unknown as {
      workspacesUsed: number
      workspacesLimit: number
      macUsed: number
    }
    expect(row.workspacesUsed).toBe(0)
    expect(row.macUsed).toBe(0)
    expect(row.workspacesUsed < row.workspacesLimit).toBe(true)
  })

  test("derives a UTC calendar-month period", async () => {
    const row = (await overlayLicenseLimits(null, POOL)) as {
      periodStart: Date
      periodEnd: Date
    }
    expect(row.periodStart.getUTCDate()).toBe(1)
    expect(row.periodStart.getUTCHours()).toBe(0)
    expect(row.periodEnd.getTime()).toBeGreaterThan(row.periodStart.getTime())
  })

  test("no limits once the license is expired past grace or missing", async () => {
    license.current = {
      state: "expired",
      limits: { maxWorkspaces: 1 },
      limitPolicies: null,
    }
    const row = (await overlayLicenseLimits(null, POOL)) as Record<
      string,
      unknown
    >
    expect(row.workspacesLimit).toBeNull()
  })

  test("custom policies move the ceiling", async () => {
    license.current.limits = { maxMonthlyActiveContacts: 100 }
    license.current.limitPolicies = {
      maxMonthlyActiveContacts: { warnAtPercent: 50, hardAtPercent: 150 },
    }
    const row = (await overlayLicenseLimits(null, POOL)) as Record<
      string,
      unknown
    >
    expect(row.macLimit).toBe(150)
  })
})
