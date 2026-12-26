import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findSettings: vi.fn(),
  upsertSettings: vi.fn(),
  rediscover: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: mocks,
}))
vi.mock("../src/ads-sync/rediscovery", () => ({
  requestRediscoveryAfterChange: mocks.rediscover,
}))

const { adsSettingsService, adsSettingsSchema, updateAdsSettingsSchema } =
  await import("../src/ads-settings")

const SAVED = {
  phoneCountMode: "perMessage",
  metaAdAccountIds: ["act_1"],
  tiktokAdvertiserIds: null,
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe("adsSettingsService", () => {
  test("a new ad account choice lists and plans the sync again at once; another setting does not", async () => {
    mocks.findSettings.mockResolvedValue(SAVED)

    await adsSettingsService.update("7", { phoneCountMode: "perMessage" })
    expect(mocks.rediscover).not.toHaveBeenCalled()

    await adsSettingsService.update("7", { adAccounts: { tiktok: ["adv-1"] } })
    expect(mocks.rediscover).toHaveBeenCalledWith("7")
  })

  test("a workspace that never saved anything counts phones per ad click and works with every account", async () => {
    mocks.findSettings.mockResolvedValue(null)

    await expect(adsSettingsService.get("1")).resolves.toEqual({
      phoneCountMode: "perAdClick",
      adAccounts: { meta: null, tiktok: null },
    })
  })

  test("returns what was saved", async () => {
    mocks.findSettings.mockResolvedValue(SAVED)

    await expect(adsSettingsService.get("1")).resolves.toEqual({
      phoneCountMode: "perMessage",
      adAccounts: { meta: ["act_1"], tiktok: null },
    })
  })

  test("update writes only the keys it was given, de-duplicated, and returns the settings", async () => {
    mocks.findSettings.mockResolvedValue(SAVED)

    await adsSettingsService.update("7", {
      adAccounts: { meta: ["act_1", "act_1", "act_2"] },
    })

    expect(mocks.upsertSettings).toHaveBeenCalledWith({
      workspaceId: "7",
      change: { metaAdAccountIds: ["act_1", "act_2"] },
    })
  })

  test("null returns a network to every account", async () => {
    mocks.findSettings.mockResolvedValue(SAVED)

    await adsSettingsService.update("7", { adAccounts: { meta: null } })

    expect(mocks.upsertSettings).toHaveBeenCalledWith({
      workspaceId: "7",
      change: { metaAdAccountIds: null },
    })
  })

  test("an empty update writes nothing", async () => {
    mocks.findSettings.mockResolvedValue(SAVED)

    await adsSettingsService.update("7", {})

    expect(mocks.upsertSettings).not.toHaveBeenCalled()
  })
})

describe("settings schemas", () => {
  test("the output needs the mode and both selections", () => {
    const ok = {
      phoneCountMode: "perContact",
      adAccounts: { meta: null, tiktok: ["123"] },
    }
    expect(adsSettingsSchema.safeParse(ok).success).toBe(true)
    expect(
      adsSettingsSchema.safeParse({ ...ok, phoneCountMode: "all" }).success,
    ).toBe(false)
    expect(
      adsSettingsSchema.safeParse({ phoneCountMode: "perContact" }).success,
    ).toBe(false)
  })

  test("the input is partial, ids have their network's shape and a list is never empty", () => {
    const parse = (input: unknown) =>
      updateAdsSettingsSchema.safeParse(input).success
    expect(parse({})).toBe(true)
    expect(parse({ adAccounts: { meta: ["act_12"] } })).toBe(true)
    expect(parse({ adAccounts: { meta: ["12"] } })).toBe(false)
    expect(parse({ adAccounts: { tiktok: ["act_12"] } })).toBe(false)
    expect(parse({ adAccounts: { meta: [] } })).toBe(false)
  })
})
