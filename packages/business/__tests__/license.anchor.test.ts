import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  getOrCreate: vi.fn(),
  upsert: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories/instance-setting", () => ({
  instanceSettingRepository: {
    get: mocks.get,
    getOrCreate: mocks.getOrCreate,
  },
}))
vi.mock("@chatbotx.io/database/repositories/license", () => ({
  licenseRepository: { upsert: mocks.upsert },
}))

const { claimAnchor, readAnchorLicenseId } = await import(
  "../src/enterprise/license/anchor"
)

const INPUT = {
  licenseId: "l1",
  token: "signed",
  expiresAt: new Date("2026-03-01T00:00:00Z"),
}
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

  test("the first activation stores the token, then claims the anchor", async () => {
    await expect(claimAnchor(INPUT)).resolves.toEqual({ status: "claimed" })
    expect(mocks.upsert).toHaveBeenCalledWith(INPUT)
    expect(mocks.getOrCreate).toHaveBeenCalledWith(KEY, "l1")
    expect(mocks.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.getOrCreate.mock.invocationCallOrder[0] as number,
    )
  })

  test("a retry for the same license claims it again", async () => {
    mocks.get.mockResolvedValue("l1")
    await expect(claimAnchor(INPUT)).resolves.toEqual({ status: "claimed" })
  })

  test("a different anchor already in place writes nothing", async () => {
    mocks.get.mockResolvedValue("other")
    await expect(claimAnchor(INPUT)).resolves.toEqual({
      status: "already_activated",
    })
    expect(mocks.upsert).not.toHaveBeenCalled()
    expect(mocks.getOrCreate).not.toHaveBeenCalled()
  })

  test("a lost claim race reports already_activated", async () => {
    mocks.getOrCreate.mockResolvedValue("other")
    await expect(claimAnchor(INPUT)).resolves.toEqual({
      status: "already_activated",
    })
  })
})
