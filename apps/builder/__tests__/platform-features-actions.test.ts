// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  upsertByOwner: vi.fn(),
  upsertById: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  tenantService: {
    upsertByOwner: mocks.upsertByOwner,
    upsertById: mocks.upsertById,
  },
}))
// The clients are reduced to the handler they wrap, so the tests call the
// exact function the server action runs.
const clientUsedBy = vi.hoisted(() => new Map<unknown, string>())
vi.mock("@/lib/safe-action", () => {
  const tagged = (client: string) => ({
    inputSchema: () => ({
      action: (handler: unknown) => {
        clientUsedBy.set(handler, client)
        return handler
      },
    }),
  })
  return {
    platformAdminActionClient: tagged("platformAdmin"),
    superAdminActionClient: tagged("superAdmin"),
  }
})

const { updatePlatformFeaturesAction, updateRootPlatformFeaturesAction } =
  (await import(
    "../src/features/platform-channels/update-platform-features.action"
  )) as unknown as Record<string, (arg: unknown) => Promise<unknown>>
const { updatePlatformFeaturesSchema } = await import(
  "../src/features/platform-channels/schema"
)

beforeEach(() => {
  vi.clearAllMocks()
})

describe("hiddenFeatures schema", () => {
  test("accepts the hideable features and an empty list", () => {
    expect(
      updatePlatformFeaturesSchema.safeParse({
        hiddenFeatures: ["ads", "ads.meta", "ads.google"],
      }).success,
    ).toBe(true)
    expect(
      updatePlatformFeaturesSchema.safeParse({ hiddenFeatures: [] }).success,
    ).toBe(true)
  })

  test("rejects an unknown feature", () => {
    expect(
      updatePlatformFeaturesSchema.safeParse({
        hiddenFeatures: ["ads.snapchat"],
      }).success,
    ).toBe(false)
  })
})

describe("who may call each action", () => {
  test("the reseller action runs on the platform-admin client, the root one on the super-admin client", () => {
    expect([
      clientUsedBy.get(updatePlatformFeaturesAction),
      clientUsedBy.get(updateRootPlatformFeaturesAction),
    ]).toEqual(["platformAdmin", "superAdmin"])
  })
})

describe("persisting hiddenFeatures", () => {
  test("the reseller action writes to the caller's own tenant, never an id from input", async () => {
    await updatePlatformFeaturesAction({
      ctx: { user: { id: "reseller-1" } },
      parsedInput: { hiddenFeatures: ["ads.google"] },
    })

    expect(mocks.upsertByOwner).toHaveBeenCalledWith("reseller-1", {
      hiddenFeatures: ["ads.google"],
    })
    expect(mocks.upsertById).not.toHaveBeenCalled()
  })

  test("the root action writes the platform ceiling on the root tenant", async () => {
    await updateRootPlatformFeaturesAction({
      parsedInput: { hiddenFeatures: ["ads"] },
    })

    expect(mocks.upsertById).toHaveBeenCalledWith(expect.any(String), {
      hiddenFeatures: ["ads"],
    })
    expect(mocks.upsertByOwner).not.toHaveBeenCalled()
  })
})
