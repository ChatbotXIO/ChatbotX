import { beforeEach, describe, expect, test, vi } from "vitest"

type LimitRow = {
  enforced: boolean
  health: "ok" | "warn" | "blocked" | "unlimited"
  metric: string
  used: number
  limit: number | null
  hardCeiling: number | null
}

const mocks = vi.hoisted(() => ({
  reconcile: vi.fn(),
  getDeploymentLimitRows: vi.fn(async () => [] as LimitRow[]),
  notifyLicenseNotices: vi.fn(async () => undefined),
  keys: new Set<string>(),
  warn: vi.fn(),
  info: vi.fn(),
}))

vi.mock("@chatbotx.io/business/license/deployment", () => ({
  deploymentQuotaService: { reconcile: mocks.reconcile },
  getDeploymentLimitRows: mocks.getDeploymentLimitRows,
  notifyLicenseNotices: mocks.notifyLicenseNotices,
  utcMonthBounds: (now: Date) => ({
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  }),
}))
vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: {
    useExisting: async () => ({
      // SET NX: only the first writer of a key gets "OK".
      set: (key: string) => {
        if (mocks.keys.has(key)) {
          return Promise.resolve(null)
        }
        mocks.keys.add(key)
        return Promise.resolve("OK")
      },
    }),
  },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: mocks.warn, info: mocks.info },
}))

const { syncDeploymentQuota } = await import(
  "../src/schedule/handlers/sync-deployment-quota"
)

const row = (overrides: Partial<LimitRow> = {}): LimitRow => ({
  enforced: true,
  health: "warn",
  metric: "workspaces",
  used: 9,
  limit: 10,
  hardCeiling: 10,
  ...overrides,
})

const warnedMetrics = () =>
  mocks.warn.mock.calls.map(([fields]) => (fields as { metric: string }).metric)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.keys.clear()
  mocks.reconcile.mockResolvedValue({ rolledOver: false })
  mocks.getDeploymentLimitRows.mockResolvedValue([])
})

describe("syncDeploymentQuota", () => {
  test("does nothing more when reconcile returns null (not enterprise)", async () => {
    mocks.reconcile.mockResolvedValue(null)

    await syncDeploymentQuota()

    expect(mocks.getDeploymentLimitRows).not.toHaveBeenCalled()
    expect(mocks.notifyLicenseNotices).not.toHaveBeenCalled()
  })

  test("warns once per metric and period (SET NX dedupe)", async () => {
    mocks.getDeploymentLimitRows.mockResolvedValue([
      row({ metric: "workspaces", health: "warn" }),
      row({ metric: "channels", health: "blocked" }),
    ])

    await syncDeploymentQuota()
    await syncDeploymentQuota()

    expect(warnedMetrics()).toEqual(["workspaces", "channels"])
    expect(mocks.notifyLicenseNotices).toHaveBeenCalledWith([
      "limitWarn",
      "limitBlocked",
    ])
  })

  test("skips unenforced and healthy rows", async () => {
    mocks.getDeploymentLimitRows.mockResolvedValue([
      row({ metric: "workspaces", enforced: false, health: "blocked" }),
      row({ metric: "channels", health: "ok" }),
      row({ metric: "mac", health: "unlimited" }),
    ])

    await syncDeploymentQuota()

    expect(mocks.warn).not.toHaveBeenCalled()
  })

  test("logs a rollover", async () => {
    mocks.reconcile.mockResolvedValue({ rolledOver: true })

    await syncDeploymentQuota()

    expect(mocks.info).toHaveBeenCalledWith(
      expect.objectContaining({ periodStart: expect.any(String) }),
      "license: deployment pool rolled over to a new UTC month",
    )
  })
})
