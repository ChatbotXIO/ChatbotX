import { beforeEach, describe, expect, test, vi } from "vitest"

type Notice = {
  kind: string
  metric?: string
  used?: number
  limit?: number | null
}

const mocks = vi.hoisted(() => ({
  reconcile: vi.fn(),
  notifyLicenseNotices: vi.fn(async () => [] as Notice[]),
  keys: new Set<string>(),
  warn: vi.fn(),
  info: vi.fn(),
}))

vi.mock("@chatbotx.io/business/license/deployment", () => ({
  deploymentQuotaService: { reconcile: mocks.reconcile },
  notifyLicenseNotices: mocks.notifyLicenseNotices,
}))
vi.mock("@chatbotx.io/analytics/mac-period", () => ({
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

const notice = (overrides: Partial<Notice> = {}): Notice => ({
  kind: "limitWarn",
  metric: "workspaces",
  used: 9,
  limit: 10,
  ...overrides,
})

const warnedMetrics = () =>
  mocks.warn.mock.calls.map(([fields]) => (fields as { metric: string }).metric)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.keys.clear()
  mocks.reconcile.mockResolvedValue({ rolledOver: false })
  mocks.notifyLicenseNotices.mockResolvedValue([])
})

describe("syncDeploymentQuota", () => {
  test("does nothing more when reconcile returns null (not enterprise)", async () => {
    mocks.reconcile.mockResolvedValue(null)

    await syncDeploymentQuota()

    expect(mocks.notifyLicenseNotices).not.toHaveBeenCalled()
  })

  test("warns once per metric and period (SET NX dedupe)", async () => {
    mocks.notifyLicenseNotices.mockResolvedValue([
      notice({ metric: "workspaces", kind: "limitWarn" }),
      notice({ metric: "channels", kind: "limitBlocked" }),
    ])

    await syncDeploymentQuota()
    await syncDeploymentQuota()

    expect(warnedMetrics()).toEqual(["workspaces", "channels"])
    expect(mocks.notifyLicenseNotices).toHaveBeenCalledWith([
      "limitWarn",
      "limitBlocked",
    ])
  })

  test("logs only limit notices", async () => {
    mocks.notifyLicenseNotices.mockResolvedValue([
      { kind: "expired" },
      { kind: "refreshFailing" },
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
