import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  dbTransaction: vi.fn(),
  lockWorkspaceForChildWrite: vi.fn(),
  upsertActivities: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.dbTransaction },
}))

vi.mock("@chatbotx.io/database/repositories/workspace", () => ({
  workspaceRepository: {
    lockWorkspaceForChildWrite: mocks.lockWorkspaceForChildWrite,
  },
}))

vi.mock("@chatbotx.io/database/repositories/contact-activity", () => ({
  CONTACT_ACTIVITY_TABLES: [],
  contactActivityRepository: { upsertActivities: mocks.upsertActivities },
}))

const { contactActivityService } = await import(
  "../src/contact-activity/service"
)

const OCCURRED_AT = new Date("2026-01-01T00:00:00Z")
const input = {
  workspaceId: "9",
  contactId: "100",
  channelPostId: "700",
  occurredAt: OCCURRED_AT,
}

describe("contactActivityService.recordPrivateReplySource", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.CONTACT_ACTIVITY_WRITES_ENABLED
    mocks.dbTransaction.mockImplementation(async (callback) => callback({}))
    mocks.lockWorkspaceForChildWrite.mockResolvedValue(true)
    mocks.upsertActivities.mockResolvedValue(1)
  })

  test("records privateReplyReceived for the internal post id", async () => {
    await contactActivityService.recordPrivateReplySource(input)

    expect(mocks.upsertActivities).toHaveBeenCalledWith(
      {
        workspaceId: "9",
        records: [
          {
            activityType: "privateReplyReceived",
            contactId: "100",
            occurredAt: OCCURRED_AT,
            parentReferenceId: "0",
            referenceId: "700",
            referenceType: "channelPost",
          },
        ],
      },
      expect.anything(),
    )
  })

  test("writes nothing without an internal post id", async () => {
    await contactActivityService.recordPrivateReplySource({
      ...input,
      channelPostId: undefined,
    })

    expect(mocks.dbTransaction).not.toHaveBeenCalled()
  })

  test("a provider post id that is not a bigint is skipped, not thrown", async () => {
    await expect(
      contactActivityService.recordPrivateReplySource({
        ...input,
        channelPostId: "1234_5678",
      }),
    ).resolves.toBeUndefined()

    expect(mocks.upsertActivities).not.toHaveBeenCalled()
  })

  test("a failing write is swallowed so the delivered send is not retried", async () => {
    mocks.upsertActivities.mockRejectedValue(new Error("connection lost"))

    await expect(
      contactActivityService.recordPrivateReplySource(input),
    ).resolves.toBeUndefined()
  })

  test("the kill switch skips the write", async () => {
    process.env.CONTACT_ACTIVITY_WRITES_ENABLED = "false"

    await contactActivityService.recordPrivateReplySource(input)
    delete process.env.CONTACT_ACTIVITY_WRITES_ENABLED

    expect(mocks.dbTransaction).not.toHaveBeenCalled()
  })
})
