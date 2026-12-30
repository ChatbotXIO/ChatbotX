import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  lockForCreate: vi.fn(),
  insertIgnoreDuplicate: vi.fn(),
  insertOrAlreadySent: vi.fn(),
  findAttributedTouchId: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (run: (tx: unknown) => unknown) => run({ tx: true }) },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  adsConversionEventRepository: {
    insertIgnoreDuplicate: mocks.insertIgnoreDuplicate,
    insertIgnoreDuplicateOrAlreadySent: mocks.insertOrAlreadySent,
  },
  metaCapiDestinationRepository: { lockForCreate: mocks.lockForCreate },
  integrationWhatsappRepository: {},
  integrationMessengerRepository: {},
  integrationInstagramRepository: {},
}))
vi.mock("../src/contact-referral-event/service", () => ({
  contactReferralEventService: {
    findAttributedTouchId: mocks.findAttributedTouchId,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueIntegrationJob: vi.fn(),
  IntegrationJobAction: {},
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { insertPendingConversionEvent } = await import(
  "../src/ads-conversion/shared"
)

const orderEvent = (over: Record<string, unknown> = {}) =>
  ({
    workspaceId: "1",
    channel: "messenger",
    integrationMessengerId: "201",
    source: "rule",
    eventType: "orderShipped",
    sourceEventId:
      "rule:r1:order:500:occurrence:orderShipped:event:orderShipped",
    storeOrderId: "500",
    contactInboxId: "ci-1",
    ...over,
  }) as never

const lock = (orderEventDedup: "oncePerOrder" | "perSource") => ({
  isDisconnected: false,
  datasetId: null,
  metaResourceId: "page-1",
  orderEventDedup,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findAttributedTouchId.mockResolvedValue(null)
})

describe("an Auto send row and the order ledger", () => {
  test("oncePerOrder writes the ledger with the row, held as Auto send for the destination's Meta resource", async () => {
    mocks.lockForCreate.mockResolvedValue(lock("oncePerOrder"))
    mocks.insertOrAlreadySent.mockResolvedValue({ inserted: { id: "ac-1" } })

    const result = await insertPendingConversionEvent(orderEvent())

    expect(result).toEqual({ inserted: { id: "ac-1" } })
    expect(mocks.insertOrAlreadySent).toHaveBeenCalledWith(
      expect.objectContaining({ storeOrderId: "500" }),
      { tx: true },
      { metaResourceId: "page-1", source: "autoSend" },
    )
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("an occurrence another way of sending already holds answers alreadySent and stores nothing", async () => {
    mocks.lockForCreate.mockResolvedValue(lock("oncePerOrder"))
    mocks.insertOrAlreadySent.mockResolvedValue({
      inserted: null,
      alreadySent: { source: "manual", originStore: "metaCapi", originId: "9" },
    })

    await expect(insertPendingConversionEvent(orderEvent())).resolves.toEqual({
      inserted: null,
      alreadySent: { by: "manual", eventId: "mc_9" },
    })
  })

  test("perSource is today's plain insert", async () => {
    mocks.lockForCreate.mockResolvedValue(lock("perSource"))
    mocks.insertIgnoreDuplicate.mockResolvedValue({ id: "ac-2" })

    await expect(insertPendingConversionEvent(orderEvent())).resolves.toEqual({
      inserted: { id: "ac-2" },
    })
    expect(mocks.insertOrAlreadySent).not.toHaveBeenCalled()
  })

  test("a row that names no order (a tag or keyword rule) is the plain insert", async () => {
    mocks.lockForCreate.mockResolvedValue(lock("oncePerOrder"))
    mocks.insertIgnoreDuplicate.mockResolvedValue({ id: "ac-3" })

    await insertPendingConversionEvent(orderEvent({ storeOrderId: null }))

    expect(mocks.insertOrAlreadySent).not.toHaveBeenCalled()
    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledOnce()
  })

  test("a destination disconnected by the user stores nothing and takes no ledger", async () => {
    mocks.lockForCreate.mockResolvedValue({
      ...lock("oncePerOrder"),
      isDisconnected: true,
    })

    await expect(insertPendingConversionEvent(orderEvent())).resolves.toBeNull()
    expect(mocks.insertOrAlreadySent).not.toHaveBeenCalled()
  })
})

describe("the ad touch of an Auto send row", () => {
  beforeEach(() => {
    mocks.lockForCreate.mockResolvedValue(lock("perSource"))
  })

  test("an organic row, with no click id and no ad id, is not looked up and keeps no touch", async () => {
    await insertPendingConversionEvent(orderEvent({ adId: null }))

    expect(mocks.findAttributedTouchId).not.toHaveBeenCalled()
    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({ referralEventId: null }),
      { tx: true },
    )
  })

  test.each([
    ["an ad id", { adId: "ad-1" }],
    ["a click id", { ctwaClid: "click-1" }],
  ])("a row with %s is credited to its touch", async (_name, attribution) => {
    mocks.findAttributedTouchId.mockResolvedValue("touch-1")

    await insertPendingConversionEvent(orderEvent(attribution))

    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({ referralEventId: "touch-1" }),
      { tx: true },
    )
  })
})
