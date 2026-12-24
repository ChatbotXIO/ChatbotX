import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ find: vi.fn(), upsert: vi.fn() }))

vi.mock("@chatbotx.io/database/repositories/ads-view-preference", () => ({
  adsViewPreferenceRepository: mocks,
}))

const { adsViewPreferenceService, updateAdsViewPreferencesSchema } =
  await import("../src/ads-preferences")

const key = { workspaceId: "1", userId: "2" }
const columns = { version: 1, visible: ["spend", "reach"] } as const
const overviewCards = { version: 1, visible: ["conv"] } as const

beforeEach(() => {
  vi.resetAllMocks()
})

describe("adsViewPreferenceService", () => {
  test("a user who never saved a view gets null parts (the UI defaults)", async () => {
    mocks.find.mockResolvedValue(null)

    await expect(adsViewPreferenceService.get(key)).resolves.toEqual({
      columns: null,
      overviewCards: null,
    })
    expect(mocks.find).toHaveBeenCalledWith(key)
  })

  test("a stored part that no longer parses reads as null, the other part is kept", async () => {
    mocks.find.mockResolvedValue({
      columns: { version: 0, order: ["spend"] },
      overviewCards,
    })

    await expect(adsViewPreferenceService.get(key)).resolves.toEqual({
      columns: null,
      overviewCards,
    })
  })

  test("update writes only the given part and returns the stored view", async () => {
    mocks.upsert.mockResolvedValue({ columns, overviewCards: null })

    await expect(
      adsViewPreferenceService.update(key, { columns }),
    ).resolves.toEqual({ columns, overviewCards: null })
    expect(mocks.upsert).toHaveBeenCalledWith({ ...key, columns })
  })
})

describe("updateAdsViewPreferencesSchema", () => {
  test("accepts one part, or null to reset it", () => {
    expect(updateAdsViewPreferencesSchema.safeParse({ columns }).success).toBe(
      true,
    )
    expect(
      updateAdsViewPreferencesSchema.safeParse({ overviewCards: null }).success,
    ).toBe(true)
  })

  test("an empty Overview card list is rejected: one card stays on", () => {
    expect(
      updateAdsViewPreferencesSchema.safeParse({
        overviewCards: { version: 1, visible: [] },
      }).success,
    ).toBe(false)
  })

  test.each([
    ["nothing to save", {}],
    ["an unknown version", { columns: { version: 2, visible: ["spend"] } }],
    ["no visible column", { columns: { version: 1, visible: [] } }],
    [
      "more than 50 ids",
      {
        columns: {
          version: 1,
          visible: Array.from({ length: 51 }, (_, i) => `c${i}`),
        },
      },
    ],
    [
      "an id over 64 chars",
      { columns: { version: 1, visible: ["x".repeat(65)] } },
    ],
    ["an id with markup", { overviewCards: { version: 1, visible: ["<b>"] } }],
  ])("rejects %s", (_, input) => {
    expect(updateAdsViewPreferencesSchema.safeParse(input).success).toBe(false)
  })
})
