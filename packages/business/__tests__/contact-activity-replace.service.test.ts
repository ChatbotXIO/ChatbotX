import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deleteByContactsAndType: vi.fn(),
  lockWorkspaceForChildWrite: vi.fn(),
  upsertActivities: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))

vi.mock("@chatbotx.io/database/repositories/workspace", () => ({
  workspaceRepository: {
    lockWorkspaceForChildWrite: mocks.lockWorkspaceForChildWrite,
  },
}))

vi.mock("@chatbotx.io/database/repositories/contact-activity", () => ({
  CONTACT_ACTIVITY_TABLES: [],
  contactActivityRepository: {
    deleteByContactsAndType: mocks.deleteByContactsAndType,
    upsertActivities: mocks.upsertActivities,
  },
}))

const { contactActivityService } = await import(
  "../src/contact-activity/service"
)

const T0 = new Date("2026-01-01T00:00:00Z")
const tx = { tag: "tx" } as never
const base = { activityType: "originatedFrom" as const, contactId: "1", tx }

describe("contactActivityService.replaceActivityTypeForContact", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.CONTACT_ACTIVITY_WRITES_ENABLED
    mocks.lockWorkspaceForChildWrite.mockResolvedValue(true)
    mocks.deleteByContactsAndType.mockResolvedValue(0)
    mocks.upsertActivities.mockResolvedValue(1)
  })

  afterEach(() => {
    delete process.env.CONTACT_ACTIVITY_WRITES_ENABLED
  })

  test("deletes only the contact's rows of that type, then inserts the replacement", async () => {
    const written = await contactActivityService.replaceActivityTypeForContact({
      ...base,
      entries: [
        { occurredAt: T0, referenceId: "77", referenceType: "ad" },
        { occurredAt: T0, referenceId: "5", referenceType: "webPage" },
      ],
      workspaceId: "9",
    })

    expect(written).toBe(true)
    expect(mocks.deleteByContactsAndType).toHaveBeenCalledWith(
      {
        activityType: "originatedFrom",
        contactIds: ["1"],
        workspaceId: "9",
      },
      tx,
    )
    expect(
      mocks.deleteByContactsAndType.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.upsertActivities.mock.invocationCallOrder[0])
    expect(mocks.upsertActivities).toHaveBeenCalledWith(
      {
        records: [
          expect.objectContaining({
            activityType: "originatedFrom",
            contactId: "1",
            referenceId: "77",
            referenceType: "ad",
          }),
          expect.objectContaining({
            activityType: "originatedFrom",
            referenceId: "5",
            referenceType: "webPage",
          }),
        ],
        workspaceId: "9",
      },
      tx,
    )
  })

  test("an empty replacement deletes and inserts nothing else", async () => {
    const written = await contactActivityService.replaceActivityTypeForContact({
      ...base,
      entries: [],
      workspaceId: "9",
    })

    expect(written).toBe(true)
    expect(mocks.deleteByContactsAndType).toHaveBeenCalledTimes(1)
    expect(mocks.upsertActivities).not.toHaveBeenCalled()
  })

  test("the kill switch off neither deletes nor inserts", async () => {
    process.env.CONTACT_ACTIVITY_WRITES_ENABLED = "false"

    const written = await contactActivityService.replaceActivityTypeForContact({
      ...base,
      entries: [{ occurredAt: T0, referenceId: "77", referenceType: "ad" }],
      workspaceId: "9",
    })

    expect(written).toBe(false)
    expect(mocks.lockWorkspaceForChildWrite).not.toHaveBeenCalled()
    expect(mocks.deleteByContactsAndType).not.toHaveBeenCalled()
    expect(mocks.upsertActivities).not.toHaveBeenCalled()
  })

  test("a pair the registry does not allow throws before anything is deleted", async () => {
    await expect(
      contactActivityService.replaceActivityTypeForContact({
        ...base,
        entries: [{ occurredAt: T0, referenceId: "5", referenceType: "flow" }],
        workspaceId: "9",
      }),
    ).rejects.toThrow("not registered")

    expect(mocks.deleteByContactsAndType).not.toHaveBeenCalled()
  })

  test("a workspace being purged keeps its rows", async () => {
    mocks.lockWorkspaceForChildWrite.mockResolvedValue(false)

    const written = await contactActivityService.replaceActivityTypeForContact({
      ...base,
      entries: [],
      workspaceId: "9",
    })

    expect(written).toBe(false)
    expect(mocks.deleteByContactsAndType).not.toHaveBeenCalled()
  })

  test("refuses an append-only activity type", async () => {
    await expect(
      contactActivityService.replaceActivityTypeForContact({
        ...base,
        activityType: "adClicked",
        entries: [],
        workspaceId: "9",
      }),
    ).rejects.toThrow("append-only")

    expect(mocks.deleteByContactsAndType).not.toHaveBeenCalled()
  })
})
