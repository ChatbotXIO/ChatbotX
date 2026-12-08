import { beforeEach, describe, expect, test, vi } from "vitest"

const sweep = vi.fn()
const deliver = vi.fn()
const error = vi.fn()

vi.mock("@chatbotx.io/business/connect-link/callback-delivery", () => ({
  sweepConnectLinks: sweep,
  deliverDueConnectLinkCallbacks: deliver,
}))
vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({ info: vi.fn(), warn: vi.fn(), error }),
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: {
    runExclusive: async ({ fn }: { fn: () => Promise<void> }) => await fn(),
  },
  distributedStore: { exists: vi.fn(async () => false) },
  isLockAcquisitionError: () => false,
}))
vi.mock("../src/lib/is-blocked-workspace", () => ({
  isBlockedWorkspace: vi.fn(async () => false),
}))

const { sweepConnectLinksJob } = await import(
  "../src/schedule/handlers/sweep-connect-links"
)

beforeEach(() => {
  sweep.mockReset()
  deliver.mockReset()
  error.mockReset()
})

describe("sweepConnectLinksJob", () => {
  test("runs delivery after a failed sweep, then rethrows the sweep error", async () => {
    const boom = new Error("sweep down")
    sweep.mockRejectedValue(boom)
    deliver.mockResolvedValue({ delivered: 0, retried: 0, gaveUp: 0 })

    await expect(sweepConnectLinksJob()).rejects.toBe(boom)

    expect(deliver).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalledWith(
      { err: boom },
      "sweepConnectLinks: sweep failed",
    )
  })

  test("a delivery failure still surfaces after a clean sweep", async () => {
    const boom = new Error("delivery down")
    sweep.mockResolvedValue({ expired: 1, purged: 0 })
    deliver.mockRejectedValue(boom)

    await expect(sweepConnectLinksJob()).rejects.toBe(boom)
  })

  test("resolves when both phases succeed", async () => {
    sweep.mockResolvedValue({ expired: 0, purged: 0 })
    deliver.mockResolvedValue({ delivered: 0, retried: 0, gaveUp: 0 })
    await expect(sweepConnectLinksJob()).resolves.toBeUndefined()
  })
})
