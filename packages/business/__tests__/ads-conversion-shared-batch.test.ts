import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  lockForCreate: vi.fn(),
  insertManyIgnoreDuplicate: vi.fn(),
  findAttributedTouchIds: vi.fn(),
  info: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  adsConversionEventRepository: {
    insertManyIgnoreDuplicate: mocks.insertManyIgnoreDuplicate,
  },
  metaCapiDestinationRepository: { lockForCreate: mocks.lockForCreate },
  latestAdTouchKey: (pin: {
    contactInboxId: string
    clickId?: string | null
    adId?: string | null
  }) =>
    JSON.stringify([pin.contactInboxId, pin.clickId || null, pin.adId || null]),
}))
vi.mock("../src/contact-referral-event/service", () => ({
  contactReferralEventService: {
    findAttributedTouchIds: mocks.findAttributedTouchIds,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueIntegrationJob: vi.fn(),
  IntegrationJobAction: {},
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: mocks.info },
}))

const { insertPendingConversionEvents } = await import(
  "../src/ads-conversion/shared"
)

const tx = { __tx: true } as never

const event = (id: string, over: Record<string, unknown> = {}) =>
  ({
    workspaceId: "1",
    channel: "messenger",
    integrationMessengerId: "201",
    source: "rule",
    eventType: "lead",
    sourceEventId: `key-${id}`,
    contactInboxId: `ci-${id}`,
    adId: "ad-1",
    ctwaClid: null,
    ...over,
  }) as never

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findAttributedTouchIds.mockResolvedValue(new Map())
  mocks.lockForCreate.mockResolvedValue({ isDisconnected: false })
  mocks.insertManyIgnoreDuplicate.mockImplementation(
    (rows: { sourceEventId: string }[]) =>
      Promise.resolve(rows.map((row) => ({ id: row.sourceEventId }))),
  )
})

describe("insertPendingConversionEvents", () => {
  test("many rows of one destination cost one touch lookup, one lock and one insert", async () => {
    const rows = Array.from({ length: 200 }, (_, i) => event(String(i)))

    const stored = await insertPendingConversionEvents(rows, tx)

    expect(stored).toHaveLength(200)
    expect(mocks.findAttributedTouchIds).toHaveBeenCalledTimes(1)
    expect(mocks.lockForCreate).toHaveBeenCalledTimes(1)
    expect(mocks.insertManyIgnoreDuplicate).toHaveBeenCalledTimes(1)
  })

  test("each destination takes its own lock and insert, in a fixed order", async () => {
    await insertPendingConversionEvents(
      [
        event("a", {
          channel: "whatsapp",
          integrationWhatsappId: "301",
          integrationMessengerId: null,
        }),
        event("b"),
        event("c"),
      ],
      tx,
    )

    expect(
      mocks.lockForCreate.mock.calls.map(([input]) => input.channel),
    ).toEqual(["messenger", "whatsapp"])
    expect(mocks.insertManyIgnoreDuplicate).toHaveBeenCalledTimes(2)
  })

  test("a disconnected destination is refused while the others still store", async () => {
    mocks.lockForCreate
      .mockResolvedValueOnce({ isDisconnected: true })
      .mockResolvedValueOnce({ isDisconnected: false })

    const stored = await insertPendingConversionEvents(
      [
        event("a"),
        event("b", {
          channel: "whatsapp",
          integrationWhatsappId: "301",
          integrationMessengerId: null,
        }),
      ],
      tx,
    )

    expect(stored.map((row: { id: string }) => row.id)).toEqual(["key-b"])
  })

  test("the touch each row is credited to is stored with it", async () => {
    mocks.findAttributedTouchIds.mockResolvedValue(
      new Map([[JSON.stringify(["ci-a", null, "ad-1"]), "touch-1"]]),
    )

    await insertPendingConversionEvents([event("a"), event("b")], tx)

    const rows = mocks.insertManyIgnoreDuplicate.mock.calls[0]?.[0]
    expect(
      rows.map(
        (row: { referralEventId: string | null }) => row.referralEventId,
      ),
    ).toEqual(["touch-1", null])
  })

  test("an organic row is left out of the touch lookup and stored with no touch", async () => {
    await insertPendingConversionEvents(
      [event("a"), event("b", { adId: null })],
      tx,
    )

    expect(mocks.findAttributedTouchIds.mock.calls[0]?.[0].pins).toEqual([
      { contactInboxId: "ci-a", clickId: null, adId: "ad-1" },
    ])
    const rows = mocks.insertManyIgnoreDuplicate.mock.calls[0]?.[0]
    expect(rows[1]).toEqual(
      expect.objectContaining({ adId: null, referralEventId: null }),
    )
  })

  test("no rows cost no query", async () => {
    await expect(insertPendingConversionEvents([], tx)).resolves.toEqual([])

    expect(mocks.findAttributedTouchIds).not.toHaveBeenCalled()
    expect(mocks.lockForCreate).not.toHaveBeenCalled()
  })

  test("a row with no integration is a programming error, not a silent drop", async () => {
    await expect(
      insertPendingConversionEvents(
        [event("a", { integrationMessengerId: null })],
        tx,
      ),
    ).rejects.toThrow("no integration")
  })
})
