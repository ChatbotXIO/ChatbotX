import { beforeEach, describe, expect, test, vi } from "vitest"

const refreshLicenseToken = vi.fn()
const runExclusive = vi.fn(async ({ fn }: { fn: () => Promise<unknown> }) =>
  fn(),
)
const lockExists = vi.fn()
const warn = vi.fn()

const notifyLicenseNotices = vi.fn(async () => undefined)

const isCloud = vi.fn(() => false)

vi.mock("@chatbotx.io/business", () => ({
  isCloud,
  refreshLicense: refreshLicenseToken,
}))
vi.mock("@chatbotx.io/business/license/deployment", () => ({
  notifyLicenseNotices,
}))
vi.mock("@chatbotx.io/redis", async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    distributedLock: { runExclusive },
    distributedStore: { exists: lockExists },
  }
})
vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({ warn }),
}))

// The handler must load after its dependencies have been mocked.
const { refreshLicense } = await import(
  "../src/schedule/handlers/refresh-license"
)

beforeEach(() => {
  refreshLicenseToken.mockReset()
  refreshLicenseToken.mockResolvedValue({
    status: "unchanged",
    expiresAt: "2026-01-01T00:00:00.000Z",
  })
  runExclusive.mockClear()
  lockExists.mockReset()
  lockExists.mockResolvedValue(false)
  warn.mockReset()
  notifyLicenseNotices.mockClear()
  isCloud.mockReset()
  isCloud.mockReturnValue(false)
})

describe("refreshLicense — notices", () => {
  test("emails the expiry, grace and refresh notices after refreshing", async () => {
    await refreshLicense()

    expect(refreshLicenseToken).toHaveBeenCalledTimes(1)
    expect(notifyLicenseNotices).toHaveBeenCalledWith([
      "expiring",
      "grace",
      "expired",
      "refreshFailing",
    ])
  })
})

describe("refreshLicense — failure and edition", () => {
  test("still sends the notices when the token refresh throws", async () => {
    const err = new Error("vendor exploded")
    refreshLicenseToken.mockRejectedValueOnce(err)

    await expect(refreshLicense()).rejects.toBe(err)
    expect(notifyLicenseNotices).toHaveBeenCalledTimes(1)
  })

  test("makes no vendor refresh call on cloud", async () => {
    isCloud.mockReturnValue(true)

    await refreshLicense()

    expect(runExclusive).not.toHaveBeenCalled()
    expect(refreshLicenseToken).not.toHaveBeenCalled()
  })
})

describe("refreshLicense", () => {
  test("runs the business refresh under the distributed lock", async () => {
    await refreshLicense()

    expect(runExclusive).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "schedule:refresh-license",
        retryTimeoutInSeconds: 0,
        timeoutInSeconds: 60,
      }),
    )
    expect(refreshLicenseToken).toHaveBeenCalledTimes(1)
  })

  test("skips successfully when another refresh holds the lock", async () => {
    const err = Object.assign(new Error("lock held"), {
      name: "LockAcquisitionError",
      code: "LOCK_ACQUISITION_FAILED",
      key: "schedule:refresh-license",
    })
    runExclusive.mockRejectedValueOnce(err)
    lockExists.mockResolvedValueOnce(true)

    await expect(refreshLicense()).resolves.toBeUndefined()

    expect(lockExists).toHaveBeenCalledWith("schedule:refresh-license")
    expect(refreshLicenseToken).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      { key: "schedule:refresh-license" },
      "Sweep skipped: another run holds the lock",
    )
  })

  test("rethrows a lock acquisition failure when no lock is held", async () => {
    const err = Object.assign(new Error("redis unavailable"), {
      name: "LockAcquisitionError",
      code: "LOCK_ACQUISITION_FAILED",
      key: "schedule:refresh-license",
    })
    runExclusive.mockRejectedValueOnce(err)
    lockExists.mockResolvedValueOnce(false)

    await expect(refreshLicense()).rejects.toBe(err)
    expect(refreshLicenseToken).not.toHaveBeenCalled()
  })
})
