import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const insertBuilder = {
    values: vi.fn(() => insertBuilder),
    onConflictDoNothing: vi.fn(() => insertBuilder),
    returning: vi.fn(async () => [{ id: "claim-1" }]),
  }
  const updateBuilder = {
    set: vi.fn(() => updateBuilder),
    where: vi.fn(async () => undefined),
  }
  return {
    insertBuilder,
    updateBuilder,
    findFirst: vi.fn(),
    insert: vi.fn(() => insertBuilder),
    update: vi.fn(() => updateBuilder),
  }
})

vi.mock("@chatbotx.io/database/client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/database/client")>()
  return {
    ...actual,
    db: {
      query: { facebookLeadAdsLeadModel: { findFirst: mocks.findFirst } },
      insert: mocks.insert,
      update: mocks.update,
    },
  }
})

vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn((callback) => callback),
  invalidateCacheByTags: vi.fn(async () => undefined),
  createRedisConnection: vi.fn(() => ({ on: vi.fn() })),
}))

vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn(),
}))

const { facebookLeadAdsLeadService } = await import(
  "../src/facebook-lead-ads-automation/service"
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.insertBuilder.returning.mockResolvedValue([{ id: "claim-1" }])
})

describe("facebookLeadAdsLeadService.setFormName", () => {
  test("updates only the form name of the claimed lead", async () => {
    await facebookLeadAdsLeadService.setFormName({
      id: "claim-1",
      formName: "Winter promo",
    })

    expect(mocks.updateBuilder.set).toHaveBeenCalledWith({
      formName: "Winter promo",
    })
  })
})

describe("facebookLeadAdsLeadService.findLatestByContact", () => {
  test("reads the newest lead of the contact, scoped to the workspace", async () => {
    mocks.findFirst.mockResolvedValue({
      leadgenId: "lead-9",
      formId: "form-3",
      formName: null,
      adgroupId: null,
    })

    const lead = await facebookLeadAdsLeadService.findLatestByContact({
      workspaceId: "ws-1",
      contactId: "contact-1",
    })

    expect(lead).toEqual({
      leadgenId: "lead-9",
      formId: "form-3",
      formName: null,
      adgroupId: null,
    })
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: {
        contactId: "contact-1",
        network: "meta",
        OR: [
          { workspaceId: "ws-1" },
          {
            workspaceId: { isNull: true },
            automation: { workspaceId: "ws-1" },
          },
        ],
      },
      orderBy: { createdAt: "desc" },
      columns: {
        leadgenId: true,
        formId: true,
        formName: true,
        adgroupId: true,
        adId: true,
        adName: true,
        adsetId: true,
        adsetName: true,
        campaignId: true,
        campaignName: true,
        createdAt: true,
      },
    })
  })

  test("returns undefined when the contact has no lead", async () => {
    mocks.findFirst.mockResolvedValue(undefined)

    await expect(
      facebookLeadAdsLeadService.findLatestByContact({
        workspaceId: "ws-1",
        contactId: "contact-1",
      }),
    ).resolves.toBeUndefined()
  })
})
