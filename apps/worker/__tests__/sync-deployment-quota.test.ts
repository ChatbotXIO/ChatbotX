import { beforeEach, describe, expect, test, vi } from "vitest"

class LockError extends Error {}

const mocks = vi.hoisted(() => ({
  reconcile: vi.fn(),
  notifyLicenseNotices: vi.fn(async () => []),
  runExclusive: vi.fn(),
  lockHeld: vi.fn(async () => false),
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
  distributedLock: { runExclusive: mocks.runExclusive },
  distributedStore: { exists: mocks.lockHeld },
  isLockAcquisitionError: (err: unknown) => err instanceof LockError,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: mocks.warn, info: mocks.info },
}))

const { syncDeploymentQuota } = await import(
  "../src/schedule/handlers/sync-deployment-quota"
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.reconcile.mockResolvedValue({ rolledOver: false })
  mocks.notifyLicenseNotices.mockResolvedValue([])
  mocks.lockHeld.mockResolvedValue(false)
  mocks.runExclusive.mockImplementation(
    ({ fn }: { fn: () => Promise<unknown> }) => fn(),
  )
})

describe("syncDeploymentQuota", () => {
  test("runs under the sync lock and never waits for it", async () => {
    await syncDeploymentQuota()

    expect(mocks.runExclusive).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "schedule:sync-deployment-quota",
        retryTimeoutInSeconds: 0,
      }),
    )
    expect(mocks.reconcile).toHaveBeenCalledTimes(1)
  })

  test("skips a run while another one holds the lock", async () => {
    mocks.runExclusive.mockRejectedValue(new LockError("busy"))
    mocks.lockHeld.mockResolvedValue(true)

    await expect(syncDeploymentQuota()).resolves.toBeUndefined()

    expect(mocks.reconcile).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledTimes(1)
  })

  test("rethrows any other failure", async () => {
    mocks.reconcile.mockRejectedValue(new Error("db down"))

    await expect(syncDeploymentQuota()).rejects.toThrow("db down")
  })

  test("does nothing more when reconcile returns null (not enterprise)", async () => {
    mocks.reconcile.mockResolvedValue(null)

    await syncDeploymentQuota()

    expect(mocks.notifyLicenseNotices).not.toHaveBeenCalled()
  })

  test("sends the limit notices (mail and log are deduped there)", async () => {
    await syncDeploymentQuota()

    expect(mocks.notifyLicenseNotices).toHaveBeenCalledWith([
      "limitWarn",
      "limitBlocked",
    ])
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
