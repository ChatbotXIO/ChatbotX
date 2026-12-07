import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  lockForCreate: vi.fn(),
  insertMany: vi.fn(),
  insertManyOrAlreadySent: vi.fn(),
  findHeldKeys: vi.fn(),
  findBlockingHolders: vi.fn(),
  enqueueSendBulk: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (run: (tx: unknown) => unknown) => run({ tx: true }) },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiDestinationRepository: { lockForCreate: mocks.lockForCreate },
  metaCapiEventRepository: {
    insertManyIgnoreDuplicate: mocks.insertMany,
    insertManyIgnoreDuplicateOrAlreadySent: mocks.insertManyOrAlreadySent,
  },
  conversionOrderOccurrenceRepository: {
    findBlockingHolders: mocks.findBlockingHolders,
  },
  importRepository: { holdsRun: vi.fn() },
  orderOccurrenceKeyOf: (key: {
    channel: string
    metaResourceId: string
    orderId: string
    eventType: string
  }) => `${key.channel}:${key.metaResourceId}:${key.orderId}:${key.eventType}`,
}))
vi.mock("../src/meta-conversions/replay-keys", () => ({
  findHeldKeys: mocks.findHeldKeys,
}))
vi.mock("../src/meta-conversions/send-queue", () => ({
  enqueueSendBulk: mocks.enqueueSendBulk,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { previewEventRows, storeEventRows } = await import(
  "../src/meta-conversions/bulk-store"
)

const destination = {
  channel: "messenger",
  integrationId: "9",
  metaResourceId: "page-1",
} as never

const row = (sourceKey: string, values: Record<string, unknown> = {}) =>
  ({
    sourceKey,
    hashes: { current: "h", accepted: ["h"] },
    reserveKey: false,
    toValues: () => ({
      workspaceId: "1",
      channel: "messenger",
      source: "offline",
      eventName: "Purchase",
      sourceKey,
      storeOrderId: "500",
      ...values,
    }),
  }) as never

const lock = (orderEventDedup: "oncePerOrder" | "perSource") => ({
  isDisconnected: false,
  datasetId: "ds",
  metaResourceId: "page-1",
  orderEventDedup,
})

const stored = (sourceKey: string) => ({
  id: `row-${sourceKey}`,
  sourceKey,
  capiStatus: "sent",
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findHeldKeys.mockResolvedValue(new Map())
  mocks.enqueueSendBulk.mockResolvedValue(undefined)
  mocks.findBlockingHolders.mockResolvedValue(new Map())
})

describe("storing a batch with the order ledger", () => {
  test("oncePerOrder hands the order rows to the ledger, and a refused row answers alreadySent with its holder", async () => {
    mocks.lockForCreate.mockResolvedValue(lock("oncePerOrder"))
    mocks.insertManyOrAlreadySent.mockResolvedValue({
      inserted: [stored("a"), stored("c")],
      alreadySent: new Map([
        [
          "b",
          { source: "autoSend", originStore: "adsConversion", originId: "7" },
        ],
      ]),
    })

    const outcomes = await storeEventRows({
      workspaceId: "1",
      destination,
      rows: [row("a"), row("b"), row("c", { storeOrderId: null })],
    })

    const [, , options] = mocks.insertManyOrAlreadySent.mock.calls[0] ?? []
    expect([...options.orderOccurrences]).toEqual([
      [
        "a",
        { metaResourceId: "page-1", eventType: "purchase", source: "offline" },
      ],
      [
        "b",
        { metaResourceId: "page-1", eventType: "purchase", source: "offline" },
      ],
    ])
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "created",
      "alreadySent",
      "created",
    ])
    expect(outcomes[1]).toMatchObject({
      alreadySent: { by: "autoSend", eventId: "ac_7" },
    })
  })

  test("perSource stores exactly as before and never touches the ledger", async () => {
    mocks.lockForCreate.mockResolvedValue(lock("perSource"))
    mocks.insertMany.mockResolvedValue([stored("a")])

    const outcomes = await storeEventRows({
      workspaceId: "1",
      destination,
      rows: [row("a")],
    })

    expect(mocks.insertManyOrAlreadySent).not.toHaveBeenCalled()
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["created"])
  })

  test("a batch with no order in it stores exactly as before", async () => {
    mocks.lockForCreate.mockResolvedValue(lock("oncePerOrder"))
    mocks.insertMany.mockResolvedValue([stored("a")])

    await storeEventRows({
      workspaceId: "1",
      destination,
      rows: [row("a", { storeOrderId: null })],
    })

    expect(mocks.insertManyOrAlreadySent).not.toHaveBeenCalled()
  })

  test("a custom event name takes no ledger even for an order", async () => {
    mocks.lockForCreate.mockResolvedValue(lock("oncePerOrder"))
    mocks.insertMany.mockResolvedValue([stored("a")])

    await storeEventRows({
      workspaceId: "1",
      destination,
      rows: [row("a", { eventName: "Redeemed" })],
    })

    expect(mocks.insertManyOrAlreadySent).not.toHaveBeenCalled()
  })
})

describe("previewing a batch", () => {
  const preview = (orderEventDedup: "oncePerOrder" | "perSource") =>
    previewEventRows({
      workspaceId: "1",
      destination,
      rows: [row("a"), row("b", { storeOrderId: null })],
      orderEventDedup,
    })

  test("reports an order event the ledger already holds as alreadySent, as the store would", async () => {
    mocks.findBlockingHolders.mockResolvedValue(
      new Map([
        [
          "messenger:page-1:500:purchase",
          { source: "manual", originStore: "metaCapi", originId: "3" },
        ],
      ]),
    )

    const outcomes = await preview("oncePerOrder")

    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "alreadySent",
      "created",
    ])
    expect(outcomes[0]).toMatchObject({
      alreadySent: { by: "manual", eventId: "mc_3" },
    })
  })

  test("a replayed row is a replay, not alreadySent, and never reaches the ledger", async () => {
    mocks.findHeldKeys.mockResolvedValue(
      new Map([["a", { requestHash: null, row: null, originId: "9" }]]),
    )

    const outcomes = await preview("oncePerOrder")

    expect(outcomes[0]?.status).toBe("replayed")
    expect(mocks.findBlockingHolders).not.toHaveBeenCalled()
  })

  test("perSource reads no ledger", async () => {
    const outcomes = await preview("perSource")

    expect(mocks.findBlockingHolders).not.toHaveBeenCalled()
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "created",
      "created",
    ])
  })

  test("a repeated source key does not refuse the first row of that key", async () => {
    const outcomes = await previewEventRows({
      workspaceId: "1",
      destination,
      rows: [row("same"), row("same")],
      orderEventDedup: "oncePerOrder",
    })

    expect(outcomes[0]?.status).toBe("created")
    expect(outcomes[1]?.status).not.toBe("alreadySent")
  })

  test("a later row for the same order occurrence is alreadySent", async () => {
    const outcomes = await previewEventRows({
      workspaceId: "1",
      destination,
      rows: [row("first"), row("second")],
      orderEventDedup: "oncePerOrder",
    })

    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "created",
      "alreadySent",
    ])
    // Nothing is stored in a dry run, so no event id is invented for the holder.
    expect(outcomes[1]).toEqual({
      status: "alreadySent",
      alreadySent: { by: "offline" },
    })
  })
})
