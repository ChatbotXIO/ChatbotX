import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findPhoneCountMode: vi.fn(),
  upsertPhoneCountMode: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: mocks,
}))

const { adsSettingsService, adsSettingsSchema } = await import(
  "../src/ads-settings"
)

beforeEach(() => {
  vi.resetAllMocks()
})

describe("adsSettingsService", () => {
  test("a workspace that never saved a mode counts phones per ad click", async () => {
    mocks.findPhoneCountMode.mockResolvedValue(null)

    await expect(adsSettingsService.get("1")).resolves.toEqual({
      phoneCountMode: "perAdClick",
    })
  })

  test("returns the saved mode", async () => {
    mocks.findPhoneCountMode.mockResolvedValue("perMessage")

    await expect(adsSettingsService.get("1")).resolves.toEqual({
      phoneCountMode: "perMessage",
    })
  })

  test("update writes the mode of that workspace and returns it", async () => {
    await expect(
      adsSettingsService.update("7", { phoneCountMode: "perContact" }),
    ).resolves.toEqual({ phoneCountMode: "perContact" })
    expect(mocks.upsertPhoneCountMode).toHaveBeenCalledWith({
      workspaceId: "7",
      phoneCountMode: "perContact",
    })
  })
})

describe("adsSettingsSchema", () => {
  test("accepts the three modes and nothing else", () => {
    for (const mode of ["perAdClick", "perContact", "perMessage"]) {
      expect(
        adsSettingsSchema.safeParse({ phoneCountMode: mode }).success,
      ).toBe(true)
    }
    expect(adsSettingsSchema.safeParse({ phoneCountMode: "all" }).success).toBe(
      false,
    )
    expect(adsSettingsSchema.safeParse({}).success).toBe(false)
  })
})
