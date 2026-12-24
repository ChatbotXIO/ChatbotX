import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  insertIgnoreDuplicate: vi.fn(),
  listDue: vi.fn(),
  deleteExpired: vi.fn(),
  findManyBySourceIds: vi.fn(),
  recordAdTouches: vi.fn(),
  enqueueRecount: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    marker: "db",
    transaction: (run: (tx: unknown) => unknown) => run({ marker: "tx" }),
  },
  toLoggableDatabaseError: (error: unknown) => error,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: async () => ({
    findManyBySourceIds: mocks.findManyBySourceIds,
  }),
  pendingAdClickRepository: {
    insertIgnoreDuplicate: mocks.insertIgnoreDuplicate,
    listDue: mocks.listDue,
    deleteExpired: mocks.deleteExpired,
  },
}))
vi.mock("../src/contact-referral-event/service", () => ({
  contactReferralEventService: { recordAdTouches: mocks.recordAdTouches },
}))
vi.mock("../src/ads-attribution/recount-enqueue", () => ({
  enqueueAdsAttributionRecountForTouches: mocks.enqueueRecount,
}))
vi.mock("../src/logger", () => ({
  logger: { error: mocks.logError, warn: mocks.logWarn },
}))

import { pendingAdClickService } from "../src/pending-ad-click"

const NOW = new Date("2026-12-01T12:00:00Z")
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000)

const input = {
  workspaceId: "1",
  contactInboxId: "3",
  sourceId: "mid.1",
  referral: { adId: "ad-1", source: "ADS" },
}

const row = {
  id: "10",
  workspaceId: "1",
  contactInboxId: "3",
  contactId: "2",
  channel: "messenger",
  sourceId: "mid.1",
  referral: input.referral,
  createdAt: minutesAgo(10),
  createdAtExact: "2026-12-01 11:50:00.123456+00",
}
const cursor = { id: "9", createdAtExact: "2026-12-01 11:40:00.000001+00" }

describe("pendingAdClickService.record", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("writes the click of an ad referral", async () => {
    await expect(pendingAdClickService.record(input)).resolves.toBe(true)

    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(input)
  })

  test("writes nothing for a referral that holds no ad", async () => {
    await expect(
      pendingAdClickService.record({
        ...input,
        referral: { ref: "launch" },
      }),
    ).resolves.toBe(false)

    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("logs a failed write and lets the message go on", async () => {
    mocks.insertIgnoreDuplicate.mockRejectedValueOnce(new Error("down"))

    await expect(pendingAdClickService.record(input)).resolves.toBe(true)

    expect(mocks.logError).toHaveBeenCalledTimes(1)
  })
})

describe("pendingAdClickService.listDue", () => {
  test("reads rows inside the repair window after the cursor", async () => {
    mocks.listDue.mockResolvedValueOnce([row])

    await expect(
      pendingAdClickService.listDue({ after: cursor, limit: 50, now: NOW }),
    ).resolves.toEqual([row])

    expect(mocks.listDue).toHaveBeenCalledWith({
      after: cursor,
      createdAfter: minutesAgo(24 * 60),
      createdBefore: minutesAgo(5),
      limit: 50,
    })
  })
})

describe("pendingAdClickService.expire", () => {
  test("deletes rows past their expiry, whatever became of them", async () => {
    mocks.deleteExpired.mockResolvedValueOnce(7)

    await expect(
      pendingAdClickService.expire({ limit: 1000, now: NOW }),
    ).resolves.toBe(7)

    expect(mocks.deleteExpired).toHaveBeenCalledWith({
      createdBefore: minutesAgo(24 * 60),
      limit: 1000,
    })
  })
})

describe("pendingAdClickService.repair", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const storedMessage = (createdAt: Date, over = {}) => ({
    contactInboxId: "3",
    sourceId: "mid.1",
    createdAt,
    ...over,
  })

  test("records the touch with the stored message's time and key", async () => {
    const storedAt = new Date("2026-12-01T11:49:00Z")
    mocks.findManyBySourceIds.mockResolvedValueOnce([storedMessage(storedAt)])

    await expect(pendingAdClickService.repair("1", [row])).resolves.toBe(1)

    expect(mocks.recordAdTouches).toHaveBeenCalledTimes(1)
    expect(mocks.recordAdTouches).toHaveBeenCalledWith(
      {
        workspaceId: "1",
        contactId: "2",
        contactInboxId: "3",
        channel: "messenger",
        referral: row.referral,
        occurrence: { occurredAt: storedAt, eventKey: "mid.1" },
      },
      { marker: "tx" },
    )
    expect(mocks.findManyBySourceIds).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        contactInboxIds: ["3"],
        sourceIds: ["mid.1"],
        consistentRead: true,
      }),
    )
  })

  test("reads the rows of a workspace once and matches each message to its own row", async () => {
    const other = {
      ...row,
      id: "11",
      contactInboxId: "4",
      sourceId: "mid.2",
      createdAt: minutesAgo(20),
    }
    mocks.findManyBySourceIds.mockResolvedValueOnce([
      storedMessage(minutesAgo(19), { contactInboxId: "4", sourceId: "mid.2" }),
      // A message of another row's inbox with this row's source id is not this row's.
      storedMessage(minutesAgo(9), { contactInboxId: "4", sourceId: "mid.1" }),
    ])

    await expect(pendingAdClickService.repair("1", [row, other])).resolves.toBe(
      1,
    )

    expect(mocks.findManyBySourceIds).toHaveBeenCalledTimes(1)
    expect(mocks.findManyBySourceIds).toHaveBeenCalledWith(
      expect.objectContaining({
        contactInboxIds: ["3", "4"],
        sourceIds: ["mid.1", "mid.2"],
        sinceTime: minutesAgo(25),
      }),
    )
    expect(mocks.recordAdTouches).toHaveBeenCalledTimes(1)
    expect(mocks.recordAdTouches).toHaveBeenCalledWith(
      expect.objectContaining({
        contactInboxId: "4",
        occurrence: { occurredAt: minutesAgo(19), eventKey: "mid.2" },
      }),
      expect.anything(),
    )
  })

  test("logs a failed touch write, keeps its row, and goes on with the next row", async () => {
    const other = { ...row, id: "11", contactInboxId: "4", sourceId: "mid.2" }
    mocks.findManyBySourceIds.mockResolvedValueOnce([
      storedMessage(NOW),
      storedMessage(NOW, { contactInboxId: "4", sourceId: "mid.2" }),
    ])
    mocks.recordAdTouches.mockRejectedValueOnce(new Error("down"))

    await expect(pendingAdClickService.repair("1", [row, other])).resolves.toBe(
      1,
    )

    expect(mocks.logWarn).toHaveBeenCalledTimes(1)
    expect(mocks.recordAdTouches).toHaveBeenCalledTimes(2)
  })

  test("asks for a recount from the touch times the write recorded, once it is committed", async () => {
    const clickedAt = new Date("2026-12-01T10:00:00Z")
    mocks.findManyBySourceIds.mockResolvedValueOnce([
      storedMessage(new Date("2026-12-01T11:49:00Z")),
    ])
    mocks.recordAdTouches.mockResolvedValueOnce([{ occurredAt: clickedAt }])

    await pendingAdClickService.repair("1", [row])

    expect(mocks.enqueueRecount).toHaveBeenCalledWith({
      workspaceId: "1",
      contactId: "2",
      contactInboxId: "3",
      touches: [{ occurredAt: clickedAt }],
    })
  })

  test("asks for no recount when the touch could not be written", async () => {
    mocks.findManyBySourceIds.mockResolvedValueOnce([
      storedMessage(new Date("2026-12-01T11:49:00Z")),
    ])
    mocks.recordAdTouches.mockRejectedValueOnce(new Error("write failed"))

    await pendingAdClickService.repair("1", [row])

    expect(mocks.enqueueRecount).not.toHaveBeenCalled()
  })

  test("lets a failed read throw so every row stays for the next run", async () => {
    mocks.findManyBySourceIds.mockRejectedValueOnce(new Error("down"))

    await expect(pendingAdClickService.repair("1", [row])).rejects.toThrow(
      "down",
    )
  })

  test("leaves the row while the message is not stored", async () => {
    mocks.findManyBySourceIds.mockResolvedValueOnce([])

    await expect(pendingAdClickService.repair("1", [row])).resolves.toBe(0)

    expect(mocks.recordAdTouches).not.toHaveBeenCalled()
  })
})

describe("pendingAdClickService.settleStoredMessage", () => {
  const stored = {
    workspaceId: "1",
    contactId: "2",
    contactInboxId: "3",
    channel: "messenger",
    sourceId: "mid.1",
    referral: row.referral,
  }
  const messageCreatedAt = new Date("2026-12-01T11:49:00Z")

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("logs the touch now with the stored message's key and time", async () => {
    await pendingAdClickService.settleStoredMessage({
      row: stored,
      messageCreatedAt,
    })

    expect(mocks.recordAdTouches).toHaveBeenCalledTimes(1)
    expect(mocks.recordAdTouches).toHaveBeenCalledWith(
      {
        workspaceId: "1",
        contactId: "2",
        contactInboxId: "3",
        channel: "messenger",
        referral: row.referral,
        occurrence: { occurredAt: messageCreatedAt, eventKey: "mid.1" },
      },
      { marker: "tx" },
    )
  })

  test("logs a failed write and leaves the row to the repair job", async () => {
    mocks.recordAdTouches.mockRejectedValueOnce(new Error("down"))

    await expect(
      pendingAdClickService.settleStoredMessage({
        row: stored,
        messageCreatedAt,
      }),
    ).resolves.toBeUndefined()

    expect(mocks.logError).toHaveBeenCalledTimes(1)
  })
})
