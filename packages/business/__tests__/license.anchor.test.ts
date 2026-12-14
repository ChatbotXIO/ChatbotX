import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  getOrCreate: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories/instance-setting", () => ({
  instanceSettingRepository: {
    get: mocks.get,
    getOrCreate: mocks.getOrCreate,
  },
}))

const { claimAnchor, readAnchorLicenseId } = await import(
  "../src/enterprise/license/anchor"
)

const KEY = "license.anchorLicenseId"

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getOrCreate.mockImplementation(async (_key, value) => value)
})

describe("license anchor", () => {
  test("reads the anchor setting", async () => {
    mocks.get.mockResolvedValue("l1")
    await expect(readAnchorLicenseId()).resolves.toBe("l1")
    expect(mocks.get).toHaveBeenCalledWith(KEY)
  })

  test("the first activation claims the anchor", async () => {
    await expect(claimAnchor("l1")).resolves.toEqual({ status: "claimed" })
    expect(mocks.getOrCreate).toHaveBeenCalledWith(KEY, "l1")
  })

  test("a different anchor already in place reports already_activated", async () => {
    mocks.getOrCreate.mockResolvedValue("other")
    await expect(claimAnchor("l1")).resolves.toEqual({
      status: "already_activated",
    })
  })
})
