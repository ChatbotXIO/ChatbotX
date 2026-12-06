import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  findWorkspaceEvent: vi.fn(),
  retryFailed: vi.fn(),
  lockWorkspaceEvent: vi.fn(),
  listResendIds: vi.fn(),
  countResends: vi.fn(),
  listResendAncestorIds: vi.fn(),
  insertIgnoreDuplicate: vi.fn(),
  lockForCreate: vi.fn(),
  readState: vi.fn(),
  findHolder: vi.fn(),
  moveKeyIfReplaceable: vi.fn(),
  lockForReissue: vi.fn(),
  reserve: vi.fn(),
  findByOrigin: vi.fn(),
  findHeldKeys: vi.fn(),
  enqueueSend: vi.fn(),
  logError: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiEventRepository: {
    findWorkspaceEvent: mocks.findWorkspaceEvent,
    retryFailed: mocks.retryFailed,
    lockWorkspaceEvent: mocks.lockWorkspaceEvent,
    listResendIds: mocks.listResendIds,
    countResends: mocks.countResends,
    listResendAncestorIds: mocks.listResendAncestorIds,
    insertIgnoreDuplicate: mocks.insertIgnoreDuplicate,
  },
  metaCapiDestinationRepository: {
    lockForCreate: mocks.lockForCreate,
    readState: mocks.readState,
  },
  conversionOrderOccurrenceRepository: {
    findHolder: mocks.findHolder,
    moveKeyIfReplaceable: mocks.moveKeyIfReplaceable,
    lockForReissue: mocks.lockForReissue,
    reserve: mocks.reserve,
  },
  conversionEventRepository: { findByOrigin: mocks.findByOrigin },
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
  enqueueSend: mocks.enqueueSend,
}))
vi.mock("../src/logger", () => ({ logger: { error: mocks.logError } }))

const {
  describeMetaEventActions,
  resendMetaCapiEvent,
  resendRefusalOf,
  retryMetaCapiEvent,
  retryRefusalOf,
} = await import("../src/meta-conversions/retry")
const { eventActionRefusalOf } = await import(
  "../src/meta-conversions/event-action-refusal"
)

const NOW = new Date("2026-12-03T12:00:00.000Z")
const DAY = 24 * 60 * 60 * 1000

const event = (overrides: object = {}) => ({
  id: "77",
  workspaceId: "1",
  channel: "messenger",
  integrationId: "9",
  contactInboxId: null,
  eventName: "Purchase",
  currency: "USD",
  contentCategory: null,
  contentName: null,
  orderId: null,
  value: "10",
  actionSource: "physical_store",
  contentType: null,
  contentIds: null,
  contents: [{ id: "p1", quantity: 2, itemPrice: 5 }],
  userData: { em: ["h"] },
  conversationId: null,
  importId: null,
  requestHash: "v1:abc",
  source: "offline",
  sourceKey: "offline:9:e",
  occurredAt: new Date(NOW.getTime() - 3 * DAY),
  capiStatus: "failed",
  capiError: "boom",
  attempt: 0,
  ...overrides,
})

const failedEvent = (overrides: object = {}) => event(overrides)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.transaction.mockImplementation((work: (tx: object) => unknown) =>
    work({ tx: true }),
  )
  mocks.lockForCreate.mockResolvedValue({
    isDisconnected: false,
    datasetId: "ds-2",
    metaResourceId: "page-1",
    orderEventDedup: "oncePerOrder",
  })
  mocks.lockForReissue.mockResolvedValue({ state: "owned" })
  mocks.reserve.mockResolvedValue(new Set(["messenger:page-1:500:purchase"]))
  mocks.readState.mockResolvedValue({ metaResourceId: "page-1" })
  mocks.findHolder.mockResolvedValue(null)
  mocks.findWorkspaceEvent.mockResolvedValue(failedEvent())
  mocks.lockWorkspaceEvent.mockImplementation((input: object) =>
    mocks.findWorkspaceEvent(input),
  )
  mocks.listResendIds.mockResolvedValue([])
  mocks.retryFailed.mockResolvedValue({
    ...failedEvent(),
    capiStatus: "pending",
    attempt: 1,
  })
  mocks.insertIgnoreDuplicate.mockImplementation((values: object) =>
    Promise.resolve({ ...values, id: "88", attempt: 0 }),
  )
  mocks.countResends.mockResolvedValue(0)
  mocks.listResendAncestorIds.mockResolvedValue([])
  mocks.enqueueSend.mockResolvedValue(undefined)
  mocks.findHeldKeys.mockResolvedValue(new Map())
})

describe("retryMetaCapiEvent", () => {
  test("moves a failed event to the next generation and queues that generation's job", async () => {
    const result = await retryMetaCapiEvent(
      { workspaceId: "1", id: "mc_77" },
      NOW,
    )

    expect(result).toEqual({
      id: "mc_77",
      status: "pending",
      enqueued: true,
      duplicate: false,
    })
    expect(mocks.retryFailed).toHaveBeenCalledWith(
      {
        id: "77",
        workspaceId: "1",
        occurredNotBefore: new Date(NOW.getTime() - 62 * DAY),
        excludedError: "capi:outcomeUnknown",
      },
      { tx: true },
    )
    expect(mocks.enqueueSend).toHaveBeenCalledWith(
      expect.objectContaining({ id: "77", attempt: 1 }),
      1,
    )
  })

  test("an event already resent as a copy is refused naming the copy, before anything moves", async () => {
    mocks.listResendIds.mockResolvedValue(["88"])

    await expect(
      retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({
      code: "notRetryable",
      data: { reason: "resentAsCopy" },
      message: expect.stringContaining("mc_88"),
    })
    expect(mocks.listResendIds).toHaveBeenCalledWith(
      { id: "77", workspaceId: "1", limit: 1 },
      { tx: true },
    )
    expect(mocks.retryFailed).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("the copy check runs under the original's row lock, so it serializes with a resend", async () => {
    const order: string[] = []
    mocks.lockWorkspaceEvent.mockImplementation(() => {
      order.push("lock")
      return Promise.resolve(failedEvent())
    })
    mocks.listResendIds.mockImplementation(() => {
      order.push("copies")
      return Promise.resolve([])
    })
    mocks.retryFailed.mockImplementation(() => {
      order.push("cas")
      return Promise.resolve({
        ...failedEvent(),
        capiStatus: "pending",
        attempt: 1,
      })
    })

    await retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)

    expect(order).toEqual(["lock", "copies", "cas"])
  })

  test("accepts the legacy numeric id too", async () => {
    await retryMetaCapiEvent({ workspaceId: "1", id: "77" }, NOW)
    expect(mocks.findWorkspaceEvent).toHaveBeenCalledWith({
      id: "77",
      workspaceId: "1",
    })
  })

  test("a chat event retries only inside the 7 day window", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(
      failedEvent({ actionSource: "business_messaging" }),
    )

    await retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)

    expect(mocks.retryFailed.mock.calls[0]?.[0].occurredNotBefore).toEqual(
      new Date(NOW.getTime() - 7 * DAY),
    )
  })

  test("a compare-and-swap that moved nothing on an old event says it is too old", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(
      failedEvent({
        actionSource: "business_messaging",
        occurredAt: new Date(NOW.getTime() - 9 * DAY),
      }),
    )
    mocks.retryFailed.mockResolvedValue(null)

    await expect(
      retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({
      code: "notRetryable",
      message: "Meta no longer accepts an event this old.",
    })
  })

  test("a lost race (already retried) is notRetryable, not a second job", async () => {
    mocks.retryFailed.mockResolvedValue(null)

    await expect(
      retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({
      code: "notRetryable",
    })
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test.each([
    ["an Auto send event (ac_)", "ac_5"],
    ["a Google Ads event (ga_)", "ga_5"],
  ])("%s is notRetryable without touching the database", async (_label, id) => {
    await expect(
      retryMetaCapiEvent({ workspaceId: "1", id }, NOW),
    ).rejects.toMatchObject({
      code: "notRetryable",
    })
    expect(mocks.findWorkspaceEvent).not.toHaveBeenCalled()
  })

  test("a malformed id is an invalid event id, for a retry and a resend", async () => {
    await expect(
      retryMetaCapiEvent({ workspaceId: "1", id: "zz" }, NOW),
    ).rejects.toMatchObject({ code: "invalidEventId" })
    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "mc_x" }, NOW),
    ).rejects.toMatchObject({ code: "invalidEventId" })
  })

  test.each([
    "9223372036854775808",
    "mc_9223372036854775808",
    "ac_99999999999999999999",
  ])("an id past the bigint range (%j) is an invalid event id for a retry and a resend", async (id) => {
    await expect(
      retryMetaCapiEvent({ workspaceId: "1", id }, NOW),
    ).rejects.toMatchObject({ code: "invalidEventId" })
    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id }, NOW),
    ).rejects.toMatchObject({ code: "invalidEventId" })
    expect(mocks.findWorkspaceEvent).not.toHaveBeenCalled()
  })

  test.each([
    ["sent", { capiStatus: "sent", capiError: null }],
    ["still pending", { capiStatus: "pending", capiError: null }],
    ["skipped", { capiStatus: "skipped_no_scope", capiError: null }],
    [
      "outcome unknown (Meta may have it)",
      { capiError: "capi:outcomeUnknown" },
    ],
  ])("an event that is %s is not retried", async (_label, change) => {
    mocks.findWorkspaceEvent.mockResolvedValue(failedEvent(change))

    await expect(
      retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({
      code: "notRetryable",
    })
    expect(mocks.retryFailed).not.toHaveBeenCalled()
  })

  describe("an event pruned from the working table", () => {
    const archived = {
      workspaceId: "1",
      originId: "77",
      channel: "messenger",
      integrationId: "9",
      orderId: "500",
      providerEventName: "Purchase",
    }
    const retry = () =>
      retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)

    beforeEach(() => {
      mocks.findWorkspaceEvent.mockResolvedValue(null)
    })

    test("is past its window if history has it", async () => {
      mocks.findByOrigin.mockResolvedValue(archived)

      await expect(retry()).rejects.toMatchObject({
        code: "notRetryable",
        message: expect.stringContaining("retry window"),
      })
    })

    test("is not found without history", async () => {
      mocks.findByOrigin.mockResolvedValue(null)

      await expect(retry()).rejects.toMatchObject({ code: "notFound" })
    })

    test("names the newer event when its order key was taken over from it", async () => {
      mocks.findByOrigin.mockResolvedValue(archived)
      mocks.findHolder.mockResolvedValue({
        source: "manual",
        originStore: "metaCapi",
        originId: "90",
      })

      await expect(retry()).rejects.toMatchObject({
        code: "notRetryable",
        message: expect.stringContaining("mc_90"),
      })
    })

    test("is past its window, not replaced, when it still holds its own key", async () => {
      mocks.findByOrigin.mockResolvedValue(archived)
      mocks.findHolder.mockResolvedValue({
        source: "manual",
        originStore: "metaCapi",
        originId: "77",
      })

      await expect(retry()).rejects.toMatchObject({
        message: expect.stringContaining("retry window"),
      })
    })
  })

  test("a disconnected destination refuses the retry inside the same transaction", async () => {
    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: true,
      datasetId: null,
    })

    await expect(
      retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({
      code: "destinationNotConnected",
    })
    expect(mocks.retryFailed).not.toHaveBeenCalled()
  })

  test("an enqueue failure leaves the event pending for the sweeper and still reports it", async () => {
    mocks.enqueueSend.mockRejectedValue(new Error("redis down"))

    const result = await retryMetaCapiEvent(
      { workspaceId: "1", id: "mc_77" },
      NOW,
    )

    expect(result).toEqual({
      id: "mc_77",
      status: "pending",
      enqueued: false,
      duplicate: false,
    })
    expect(mocks.logError).toHaveBeenCalledTimes(1)
  })
})

describe("an order event follows the ledger first (retry and resend)", () => {
  const failedOrderEvent = () =>
    event({ capiStatus: "failed", capiError: null, storeOrderId: "500" })
  const key = {
    workspaceId: "1",
    channel: "messenger",
    metaResourceId: "page-1",
    orderId: "500",
    eventType: "purchase",
  }
  const heldBy = {
    state: "replaced",
    holder: { source: "manual", originStore: "metaCapi", originId: "90" },
  }

  beforeEach(() => {
    mocks.findWorkspaceEvent.mockResolvedValue(failedOrderEvent())
  })

  test("a resend hands the ledger key from the original to the copy", async () => {
    await resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)

    expect(mocks.lockForReissue).toHaveBeenCalledWith(
      { key, originId: "77" },
      { tx: true },
    )
    expect(mocks.moveKeyIfReplaceable).toHaveBeenCalledWith(
      {
        key,
        from: { originStore: "metaCapi", originId: "77" },
        to: { originStore: "metaCapi", originId: "88" },
      },
      { tx: true },
    )
  })

  test("a copy carries the original's contact, order and import row links", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(
      event({
        capiStatus: "failed",
        storeOrderId: "500",
        contactId: "30",
        importId: "12",
        importRow: 4,
      }),
    )

    await resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)

    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        storeOrderId: "500",
        contactId: "30",
        importId: "12",
        importRow: 4,
        resendOfEventId: "77",
      }),
      { tx: true },
    )
  })

  test("resending a copy moves the order key from that copy to the next one", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(
      event({
        id: "88",
        capiStatus: "failed",
        storeOrderId: "500",
        resendOfEventId: "77",
        sourceKey: "resend:77:1",
      }),
    )
    mocks.insertIgnoreDuplicate.mockImplementation((values: object) =>
      Promise.resolve({ ...values, id: "99", attempt: 0 }),
    )

    await resendMetaCapiEvent({ workspaceId: "1", id: "mc_88" }, NOW)

    expect(mocks.lockForReissue).toHaveBeenCalledWith(
      { key, originId: "88" },
      { tx: true },
    )
    expect(mocks.moveKeyIfReplaceable).toHaveBeenCalledWith(
      {
        key,
        from: { originStore: "metaCapi", originId: "88" },
        to: { originStore: "metaCapi", originId: "99" },
      },
      { tx: true },
    )
  })

  test("a resend of an event nobody holds a key for reserves the key for the copy", async () => {
    mocks.lockForReissue.mockResolvedValue({ state: "none" })

    await resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)

    expect(mocks.moveKeyIfReplaceable).not.toHaveBeenCalled()
    expect(mocks.reserve).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          ...key,
          originStore: "metaCapi",
          originId: "88",
        }),
      ],
      { tx: true },
    )
  })

  test("a retry of an event that holds no key reserves it for the original before it moves", async () => {
    mocks.lockForReissue.mockResolvedValue({ state: "none" })
    mocks.retryFailed.mockResolvedValue({
      ...failedEvent(),
      capiStatus: "pending",
      attempt: 1,
    })

    await retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)

    expect(mocks.reserve).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          ...key,
          originStore: "metaCapi",
          originId: "77",
        }),
      ],
      { tx: true },
    )
    expect(mocks.reserve.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.retryFailed.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("a retry that loses the key reservation to a concurrent send is refused naming the holder and moves nothing", async () => {
    mocks.lockForReissue.mockResolvedValue({ state: "none" })
    mocks.reserve.mockResolvedValue(new Set())
    mocks.findHolder.mockResolvedValue({
      source: "manual",
      originStore: "metaCapi",
      originId: "90",
    })

    await expect(
      retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({
      data: { reason: "orderEventSentAgain" },
      message: expect.stringContaining("mc_90"),
    })
    expect(mocks.retryFailed).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("a resend that loses the key reservation to a concurrent send rolls back and names the holder", async () => {
    mocks.lockForReissue.mockResolvedValue({ state: "none" })
    mocks.reserve.mockResolvedValue(new Set())
    mocks.findHolder.mockResolvedValue({
      source: "manual",
      originStore: "metaCapi",
      originId: "90",
    })

    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({
      code: "notRetryable",
      data: { reason: "orderEventSentAgain" },
      message: expect.stringContaining("mc_90"),
    })
    expect(mocks.findHolder).toHaveBeenCalledWith(key, { tx: true })
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("a lost reservation whose holder already vanished is a typed race refusal", async () => {
    mocks.lockForReissue.mockResolvedValue({ state: "none" })
    mocks.reserve.mockResolvedValue(new Set())

    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({ data: { reason: "resendRaced" } })
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("an idempotency-keyed resend that loses the reservation is refused and queues nothing", async () => {
    mocks.lockForReissue.mockResolvedValue({ state: "none" })
    mocks.reserve.mockResolvedValue(new Set())
    mocks.findHolder.mockResolvedValue({
      source: "manual",
      originStore: "metaCapi",
      originId: "90",
    })

    await expect(
      resendMetaCapiEvent(
        { workspaceId: "1", id: "mc_77", idempotencyKey: "op-1" },
        NOW,
      ),
    ).rejects.toMatchObject({
      code: "notRetryable",
      data: { reason: "orderEventSentAgain" },
    })
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  describe("a copy of a sent original (the original kept the key)", () => {
    const copyB = (overrides: object = {}) =>
      event({
        id: "88",
        capiStatus: "failed",
        capiError: null,
        storeOrderId: "500",
        resendOfEventId: "77",
        sourceKey: "resend:77:1",
        ...overrides,
      })
    const heldByOriginal = {
      state: "replaced",
      holder: { source: "manual", originStore: "metaCapi", originId: "77" },
    }

    beforeEach(() => {
      mocks.findWorkspaceEvent.mockResolvedValue(copyB())
      mocks.lockForReissue.mockResolvedValue(heldByOriginal)
    })

    test("retrying the copy is allowed and leaves the ledger untouched", async () => {
      mocks.retryFailed.mockResolvedValue({
        ...copyB(),
        capiStatus: "pending",
        attempt: 1,
      })

      await expect(
        retryMetaCapiEvent({ workspaceId: "1", id: "mc_88" }, NOW),
      ).resolves.toMatchObject({ id: "mc_88", status: "pending" })
      expect(mocks.moveKeyIfReplaceable).not.toHaveBeenCalled()
      expect(mocks.reserve).not.toHaveBeenCalled()
    })

    test("resending the copy is allowed and leaves the ledger untouched", async () => {
      mocks.insertIgnoreDuplicate.mockImplementation((values: object) =>
        Promise.resolve({ ...values, id: "99", attempt: 0 }),
      )

      await expect(
        resendMetaCapiEvent({ workspaceId: "1", id: "mc_88" }, NOW),
      ).resolves.toMatchObject({ id: "mc_99", duplicate: false })
      expect(mocks.moveKeyIfReplaceable).not.toHaveBeenCalled()
      expect(mocks.reserve).not.toHaveBeenCalled()
    })

    test("a copy whose key a different newer event holds is still refused", async () => {
      mocks.lockForReissue.mockResolvedValue(heldBy)

      await expect(
        retryMetaCapiEvent({ workspaceId: "1", id: "mc_88" }, NOW),
      ).rejects.toMatchObject({ data: { reason: "orderEventSentAgain" } })
    })

    test("a direct copy of the holder reads no lineage", async () => {
      await retryMetaCapiEvent({ workspaceId: "1", id: "mc_88" }, NOW)

      expect(mocks.listResendAncestorIds).not.toHaveBeenCalled()
    })

    test("an event that is no copy reads no lineage", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(
        copyB({ resendOfEventId: null }),
      )
      mocks.lockForReissue.mockResolvedValue({
        state: "replaced",
        holder: { source: "manual", originStore: "metaCapi", originId: "55" },
      })

      await expect(
        retryMetaCapiEvent({ workspaceId: "1", id: "mc_88" }, NOW),
      ).rejects.toMatchObject({ data: { reason: "orderEventSentAgain" } })
      expect(mocks.listResendAncestorIds).not.toHaveBeenCalled()
    })

    describe("a copy of a copy (the key stays on the first event)", () => {
      const copyC = () =>
        event({
          id: "99",
          capiStatus: "failed",
          capiError: null,
          storeOrderId: "500",
          resendOfEventId: "88",
          sourceKey: "resend:88:1",
        })

      beforeEach(() => {
        mocks.findWorkspaceEvent.mockResolvedValue(copyC())
        mocks.listResendAncestorIds.mockResolvedValue(["77"])
      })

      test("retrying it is allowed and leaves the ledger untouched", async () => {
        mocks.retryFailed.mockResolvedValue({
          ...copyC(),
          capiStatus: "pending",
          attempt: 1,
        })

        await expect(
          retryMetaCapiEvent({ workspaceId: "1", id: "mc_99" }, NOW),
        ).resolves.toMatchObject({ id: "mc_99", status: "pending" })
        expect(mocks.listResendAncestorIds).toHaveBeenCalledWith(
          { id: "88", workspaceId: "1" },
          { tx: true },
        )
        expect(mocks.moveKeyIfReplaceable).not.toHaveBeenCalled()
        expect(mocks.reserve).not.toHaveBeenCalled()
      })

      test("resending it is allowed and leaves the ledger untouched", async () => {
        mocks.insertIgnoreDuplicate.mockImplementation((values: object) =>
          Promise.resolve({ ...values, id: "100", attempt: 0 }),
        )

        await expect(
          resendMetaCapiEvent({ workspaceId: "1", id: "mc_99" }, NOW),
        ).resolves.toMatchObject({ id: "mc_100", duplicate: false })
        expect(mocks.moveKeyIfReplaceable).not.toHaveBeenCalled()
        expect(mocks.reserve).not.toHaveBeenCalled()
      })

      test("a holder outside its lineage is still refused", async () => {
        mocks.lockForReissue.mockResolvedValue({
          state: "replaced",
          holder: { source: "manual", originStore: "metaCapi", originId: "55" },
        })

        await expect(
          retryMetaCapiEvent({ workspaceId: "1", id: "mc_99" }, NOW),
        ).rejects.toMatchObject({ data: { reason: "orderEventSentAgain" } })
      })
    })
  })

  test("retrying an original whose key moved to its copy says it was resent, not that a newer event replaced it", async () => {
    mocks.lockForReissue.mockResolvedValue({
      state: "replaced",
      holder: { source: "manual", originStore: "metaCapi", originId: "88" },
    })
    mocks.listResendIds.mockResolvedValue(["88"])

    await expect(
      retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({
      code: "notRetryable",
      data: { reason: "resentAsCopy" },
      message: expect.stringContaining("mc_88"),
    })
    expect(mocks.retryFailed).not.toHaveBeenCalled()
  })

  test.each([
    ["retry", () => retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)],
    [
      "resend",
      () => resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ],
  ])("a %s of an event a newer one replaced is refused naming it, before anything moves", async (_name, run) => {
    mocks.lockForReissue.mockResolvedValue(heldBy)

    await expect(run()).rejects.toMatchObject({
      code: "notRetryable",
      message: expect.stringContaining("mc_90"),
    })
    expect(mocks.retryFailed).not.toHaveBeenCalled()
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("a resend reloads the original under its row lock and refuses one a retry moved to pending meanwhile", async () => {
    mocks.lockWorkspaceEvent.mockResolvedValue(
      event({ capiStatus: "pending", capiError: null, storeOrderId: "500" }),
    )

    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({ code: "notRetryable" })
    expect(mocks.lockWorkspaceEvent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "77" }),
      { tx: true },
    )
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("a retry that went first leaves the original pending, so the resend that follows is refused (both orders never both send)", async () => {
    mocks.lockWorkspaceEvent.mockResolvedValue(
      event({ capiStatus: "pending", capiError: null, storeOrderId: "500" }),
    )

    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({ data: { reason: "stillSending" } })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("a resend of an original pruned before the lock is not found", async () => {
    mocks.lockWorkspaceEvent.mockResolvedValue(null)

    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("an identical resend that lost the race to the first returns that copy, not orderEventSentAgain", async () => {
    mocks.lockForReissue.mockResolvedValue(heldBy)
    const firstKey = `resend:77:${await sha256Hex("op-1")}`
    mocks.findHeldKeys.mockImplementation((_input: object, tx?: object) =>
      Promise.resolve(
        tx
          ? new Map([
              [
                firstKey,
                {
                  row: { ...event(), id: "90", capiStatus: "pending" },
                  originId: "90",
                  requestHash: null,
                },
              ],
            ])
          : new Map(),
      ),
    )

    const result = await resendMetaCapiEvent(
      { workspaceId: "1", id: "mc_77", idempotencyKey: "op-1" },
      NOW,
    )

    expect(result).toEqual({
      id: "mc_90",
      status: "pending",
      enqueued: false,
      duplicate: true,
    })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("a different resend key of an event a newer one replaced is still refused", async () => {
    mocks.lockForReissue.mockResolvedValue(heldBy)

    await expect(
      resendMetaCapiEvent(
        { workspaceId: "1", id: "mc_77", idempotencyKey: "op-2" },
        NOW,
      ),
    ).rejects.toMatchObject({
      code: "notRetryable",
      message: expect.stringContaining("mc_90"),
    })
  })

  test("an original deleted meanwhile is not found, not a database error", async () => {
    mocks.lockForReissue.mockResolvedValue({ state: "gone" })

    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("perSource and events of no order take no lock and keep today's behavior", async () => {
    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: false,
      datasetId: "ds-2",
      metaResourceId: "page-1",
      orderEventDedup: "perSource",
    })

    await resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)
    mocks.findWorkspaceEvent.mockResolvedValue(
      event({ capiStatus: "failed", capiError: null, storeOrderId: null }),
    )
    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: false,
      datasetId: "ds-2",
      metaResourceId: "page-1",
      orderEventDedup: "oncePerOrder",
    })
    await retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)

    expect(mocks.lockForReissue).not.toHaveBeenCalled()
    expect(mocks.moveKeyIfReplaceable).not.toHaveBeenCalled()
    expect(mocks.reserve).not.toHaveBeenCalled()
  })
})

describe("resendMetaCapiEvent", () => {
  const sent = (overrides: object = {}) =>
    event({ capiStatus: "sent", capiError: null, ...overrides })

  test("creates a new event with a numbered sourceKey and the original's lineage", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(sent())
    mocks.countResends.mockResolvedValue(2)

    const result = await resendMetaCapiEvent(
      { workspaceId: "1", id: "mc_77", createdById: "u1" },
      NOW,
    )

    expect(result).toEqual({
      id: "mc_88",
      status: "pending",
      enqueued: true,
      duplicate: false,
    })
    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceKey: "resend:77:3",
        resendOfEventId: "77",
        capiStatus: "pending",
        createdById: "u1",
        datasetId: "ds-2",
        source: "offline",
        contactInboxId: null,
        eventName: "Purchase",
        userData: { em: ["h"] },
        contents: [{ id: "p1", quantity: 2, itemPrice: 5 }],
      }),
      { tx: true },
    )
    expect(mocks.enqueueSend).toHaveBeenCalledTimes(1)
  })

  test("two concurrent resends take consecutive numbers", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(sent())
    mocks.insertIgnoreDuplicate
      .mockResolvedValueOnce(null)
      .mockImplementationOnce((values: object) =>
        Promise.resolve({ ...values, id: "89", attempt: 0 }),
      )

    await resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW)

    expect(
      mocks.insertIgnoreDuplicate.mock.calls.map((call) => call[0].sourceKey),
    ).toEqual(["resend:77:1", "resend:77:2"])
  })

  test("a failed or outcomeUnknown event may be resent: that is the explicit way past the retry rule", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(
      failedEvent({ capiError: "capi:outcomeUnknown" }),
    )

    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).resolves.toMatchObject({
      status: "pending",
    })
  })

  test.each([
    ["in flight", { capiStatus: "sending", capiError: null }],
    ["pending", { capiStatus: "pending", capiError: null }],
    ["a test event", { source: "manualTest" }],
    ["past the window", { occurredAt: new Date(NOW.getTime() - 63 * DAY) }],
  ])("refuses an event that is %s", async (_label, change) => {
    mocks.findWorkspaceEvent.mockResolvedValue(sent(change))

    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({
      code: "notRetryable",
    })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("only Meta events can be resent", async () => {
    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "ga_1" }, NOW),
    ).rejects.toMatchObject({
      code: "notRetryable",
    })
  })

  test("a disconnected destination refuses the copy", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(sent())
    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: true,
      datasetId: null,
    })

    await expect(
      resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
    ).rejects.toMatchObject({
      code: "destinationNotConnected",
    })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  describe("with an idempotencyKey", () => {
    const sourceKeyOf = async (key: string) =>
      `resend:77:${await sha256Hex(key)}`

    test("stores one copy under a key made of the original and the operation key, reserved in the ledger", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(sent())

      const result = await resendMetaCapiEvent(
        { workspaceId: "1", id: "mc_77", idempotencyKey: "op-1" },
        NOW,
      )

      expect(result).toMatchObject({
        id: "mc_88",
        status: "pending",
        duplicate: false,
      })
      expect(mocks.countResends).not.toHaveBeenCalled()
      expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceKey: await sourceKeyOf("op-1"),
          resendOfEventId: "77",
        }),
        { tx: true },
        { reserveKey: true },
      )
    })

    test("another key is another resend", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(sent())

      await resendMetaCapiEvent(
        { workspaceId: "1", id: "mc_77", idempotencyKey: "op-1" },
        NOW,
      )
      await resendMetaCapiEvent(
        { workspaceId: "1", id: "mc_77", idempotencyKey: "op-2" },
        NOW,
      )

      const keys = mocks.insertIgnoreDuplicate.mock.calls.map(
        (call) => call[0].sourceKey,
      )
      expect(new Set(keys).size).toBe(2)
    })

    test("a repeated key returns the first copy and makes and queues nothing", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(sent())
      mocks.findHeldKeys.mockResolvedValue(
        new Map([
          [
            await sourceKeyOf("op-1"),
            {
              row: { ...event(), id: "88", capiStatus: "sent" },
              originId: "88",
              requestHash: null,
            },
          ],
        ]),
      )

      const result = await resendMetaCapiEvent(
        { workspaceId: "1", id: "mc_77", idempotencyKey: "op-1" },
        NOW,
      )

      expect(result).toEqual({
        id: "mc_88",
        status: "sent",
        enqueued: false,
        duplicate: true,
      })
      expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
      expect(mocks.enqueueSend).not.toHaveBeenCalled()
    })

    test("a repeated key after the copy's working row was pruned is answered from its history row", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(null)
      mocks.findByOrigin.mockImplementation(
        ({ originId }: { originId: string }) =>
          Promise.resolve(
            originId === "77"
              ? { channel: "messenger" }
              : {
                  originId: "88",
                  rawSource: "offline",
                  status: "sent",
                  statusReason: null,
                  providerEventName: "Purchase",
                  externalOrderId: null,
                  errorCode: null,
                  originCreatedAt: NOW,
                  occurredAt: NOW,
                  sentAt: NOW,
                },
          ),
      )
      mocks.findHeldKeys.mockResolvedValue(
        new Map([
          [
            await sourceKeyOf("op-1"),
            { row: null, originId: "88", requestHash: null },
          ],
        ]),
      )

      const result = await resendMetaCapiEvent(
        { workspaceId: "1", id: "mc_77", idempotencyKey: "op-1" },
        NOW,
      )

      expect(result).toEqual({
        id: "mc_88",
        status: "sent",
        enqueued: false,
        duplicate: true,
      })
      expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    })

    test("a key whose copy was deleted is a typed refusal, never a plain error", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(sent())
      mocks.findByOrigin.mockResolvedValue(null)
      mocks.findHeldKeys.mockResolvedValue(
        new Map([
          [
            await sourceKeyOf("op-1"),
            { row: null, originId: "88", requestHash: null },
          ],
        ]),
      )

      await expect(
        resendMetaCapiEvent(
          { workspaceId: "1", id: "mc_77", idempotencyKey: "op-1" },
          NOW,
        ),
      ).rejects.toMatchObject({ code: "notRetryable" })
    })

    test("losing the insert race to a concurrent request with the same key returns the winner's copy", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(sent())
      mocks.insertIgnoreDuplicate.mockResolvedValue(null)
      mocks.findHeldKeys.mockResolvedValueOnce(new Map()).mockResolvedValueOnce(
        new Map([
          [
            await sourceKeyOf("op-1"),
            {
              row: { ...event(), id: "89", capiStatus: "pending" },
              originId: "89",
              requestHash: null,
            },
          ],
        ]),
      )

      const result = await resendMetaCapiEvent(
        { workspaceId: "1", id: "mc_77", idempotencyKey: "op-1" },
        NOW,
      )

      expect(result).toMatchObject({ id: "mc_89", duplicate: true })
      expect(mocks.enqueueSend).not.toHaveBeenCalled()
    })
  })
})

/** The refusal an API caller gets carries its stable reason, which the browser words itself. */
const reasonOf = async (run: () => Promise<unknown>) => {
  try {
    await run()
  } catch (error) {
    return eventActionRefusalOf(error)
  }
  return null
}

describe("the reason a retry or resend is refused", () => {
  test.each([
    ["sent", { capiStatus: "sent", capiError: null }, "notFailed"],
    ["outcome unknown", { capiError: "capi:outcomeUnknown" }, "outcomeUnknown"],
    [
      "too old for chat",
      {
        actionSource: "business_messaging",
        occurredAt: new Date(NOW.getTime() - 9 * DAY),
      },
      "tooOld",
    ],
  ])("a retry of an event that is %s says %s", async (_label, change, reason) => {
    mocks.findWorkspaceEvent.mockResolvedValue(failedEvent(change))

    expect(
      await reasonOf(() =>
        retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
      ),
    ).toBe(reason)
  })

  test.each([
    ["an Auto send id", "ac_5", "notMetaEvent"],
    ["a Google id", "ga_5", "notMetaEvent"],
  ])("%s is %s", async (_label, id, reason) => {
    expect(
      await reasonOf(() => retryMetaCapiEvent({ workspaceId: "1", id }, NOW)),
    ).toBe(reason)
  })

  test("a retry that lost the race says it is already being retried", async () => {
    mocks.retryFailed.mockResolvedValue(null)

    expect(
      await reasonOf(() =>
        retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
      ),
    ).toBe("alreadyRetrying")
  })

  test("a disconnected destination and a replaced order event each have their own reason", async () => {
    mocks.lockForCreate.mockResolvedValue({ isDisconnected: true })
    expect(
      await reasonOf(() =>
        retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
      ),
    ).toBe("destinationNotConnected")

    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: false,
      datasetId: "d",
      metaResourceId: "page-1",
      orderEventDedup: "oncePerOrder",
    })
    mocks.findWorkspaceEvent.mockResolvedValue(
      failedEvent({ source: "manual", storeOrderId: "500" }),
    )
    mocks.lockForReissue.mockResolvedValue({
      state: "replaced",
      holder: { source: "manual", originStore: "metaCapi", originId: "90" },
    })
    expect(
      await reasonOf(() =>
        retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
      ),
    ).toBe("orderEventSentAgain")
  })

  test("a pruned event is past its retry window, or not found", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(null)
    mocks.findByOrigin.mockResolvedValue({
      workspaceId: "1",
      originId: "77",
      channel: "messenger",
      integrationId: "9",
      orderId: null,
      providerEventName: "Purchase",
    })
    expect(
      await reasonOf(() =>
        retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
      ),
    ).toBe("pastRetryWindow")

    mocks.findByOrigin.mockResolvedValue(null)
    expect(
      await reasonOf(() =>
        retryMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
      ),
    ).toBe("notFound")
  })

  test.each([
    ["still being sent", { capiStatus: "pending" }, "stillSending"],
    ["a test", { source: "manualTest" }, "testEvent"],
    ["too old", { occurredAt: new Date(NOW.getTime() - 63 * DAY) }, "tooOld"],
  ])("a resend of an event that is %s says %s", async (_label, change, reason) => {
    mocks.findWorkspaceEvent.mockResolvedValue(failedEvent(change))

    expect(
      await reasonOf(() =>
        resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
      ),
    ).toBe(reason)
  })

  test("a resend of a send made in test mode says testEvent and makes no copy", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(failedEvent())
    mocks.findByOrigin.mockResolvedValue({ isTest: true })

    expect(
      await reasonOf(() =>
        resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
      ),
    ).toBe("testEvent")
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("two resends at once say so", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)

    expect(
      await reasonOf(() =>
        resendMetaCapiEvent({ workspaceId: "1", id: "mc_77" }, NOW),
      ),
    ).toBe("resendRaced")
  })

  test("an error that is not a declared refusal has no reason", () => {
    expect(eventActionRefusalOf(new Error("boom"))).toBeNull()
  })
})

describe("the rules Retry and Send as new event are offered by", () => {
  const view = (overrides: object = {}) => ({
    capiStatus: "failed" as const,
    capiError: "boom",
    source: "offline" as const,
    actionSource: "physical_store" as const,
    occurredAt: new Date(NOW.getTime() - 3 * DAY),
    ...overrides,
  })

  test("one rule backs the retry itself and the detail: the same predicate answers both", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(failedEvent())

    expect(retryRefusalOf(view(), NOW)).toBeNull()
    const actions = await describeMetaEventActions(
      { workspaceId: "1", id: "77" },
      NOW,
    )
    expect(actions.retry).toEqual({ allowed: true })
  })

  test.each([
    [{}, null],
    [{ capiStatus: "sent" }, "notFailed"],
    [{ capiError: "capi:outcomeUnknown" }, "outcomeUnknown"],
    [
      {
        actionSource: "business_messaging",
        occurredAt: new Date(NOW.getTime() - 8 * DAY),
      },
      "tooOld",
    ],
    [{ occurredAt: new Date(NOW.getTime() - 8 * DAY) }, null],
  ])("Retry for %j is %s", (change, refusal) => {
    expect(retryRefusalOf(view(change), NOW)).toBe(refusal)
  })

  test.each([
    [{ capiStatus: "sent" }, null],
    [{ capiStatus: "skipped_no_scope" }, null],
    [{ capiError: "capi:outcomeUnknown" }, null],
    [{ capiStatus: "pending" }, "stillSending"],
    [{ capiStatus: "sending" }, "stillSending"],
    [{ source: "manualTest" }, "testEvent"],
    [{ occurredAt: new Date(NOW.getTime() - 63 * DAY) }, "tooOld"],
  ])("Send as new event for %j is %s", (change, refusal) => {
    expect(resendRefusalOf(view(change), NOW, null)).toBe(refusal)
  })

  test("a send made while the Page-wide test mode was on cannot be sent as new, and a normal one can", () => {
    expect(resendRefusalOf(view(), NOW, { isTest: true })).toBe("testEvent")
    expect(resendRefusalOf(view(), NOW, { isTest: false })).toBeNull()
  })

  test("the event detail agrees: a test-mode send offers no Send as new event", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(failedEvent())
    mocks.readState.mockResolvedValue({
      isDisconnected: false,
      metaResourceId: "1",
      orderEventDedup: "perSource",
    })
    mocks.findByOrigin.mockResolvedValue({ isTest: true })

    const actions = await describeMetaEventActions(
      { workspaceId: "1", id: "77" },
      NOW,
    )

    expect(actions.resend).toEqual({ allowed: false, reason: "testEvent" })
    expect(actions.retry.allowed).toBe(true)
  })

  describe("what only the stores can tell", () => {
    const actions = () =>
      describeMetaEventActions({ workspaceId: "1", id: "77" }, NOW)

    test("a disconnected destination closes both, without reading the order ledger", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(failedEvent())
      mocks.readState.mockResolvedValue({
        isDisconnected: true,
        metaResourceId: "page-1",
        orderEventDedup: "oncePerOrder",
      })

      expect(await actions()).toEqual({
        retry: { allowed: false, reason: "destinationNotConnected" },
        resend: { allowed: false, reason: "destinationNotConnected" },
      })
      expect(mocks.findHolder).not.toHaveBeenCalled()
    })

    test("a destination that is gone closes both", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(failedEvent())
      mocks.readState.mockResolvedValue(null)

      expect((await actions()).retry).toEqual({
        allowed: false,
        reason: "destinationNotConnected",
      })
    })

    test("a newer event that holds the order's key closes both; the event's own key does not", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(
        failedEvent({ source: "manual", storeOrderId: "500" }),
      )
      mocks.readState.mockResolvedValue({
        isDisconnected: false,
        metaResourceId: "page-1",
        orderEventDedup: "oncePerOrder",
      })
      mocks.findHolder.mockResolvedValue({
        source: "manual",
        originStore: "metaCapi",
        originId: "90",
      })
      expect(await actions()).toEqual({
        retry: { allowed: false, reason: "orderEventSentAgain" },
        resend: { allowed: false, reason: "orderEventSentAgain" },
      })

      mocks.findHolder.mockResolvedValue({
        source: "manual",
        originStore: "metaCapi",
        originId: "77",
      })
      expect(await actions()).toEqual({
        retry: { allowed: true },
        resend: { allowed: true },
      })
    })

    test("a copy whose original kept the key is open for both actions", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(
        failedEvent({
          source: "manual",
          storeOrderId: "500",
          resendOfEventId: "70",
        }),
      )
      mocks.readState.mockResolvedValue({
        isDisconnected: false,
        metaResourceId: "page-1",
        orderEventDedup: "oncePerOrder",
      })
      mocks.findHolder.mockResolvedValue({
        source: "manual",
        originStore: "metaCapi",
        originId: "70",
      })

      expect(await actions()).toEqual({
        retry: { allowed: true },
        resend: { allowed: true },
      })
    })

    test("a copy of a copy is open for both actions when the first event holds the key", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(
        failedEvent({
          source: "manual",
          storeOrderId: "500",
          resendOfEventId: "88",
        }),
      )
      mocks.readState.mockResolvedValue({
        isDisconnected: false,
        metaResourceId: "page-1",
        orderEventDedup: "oncePerOrder",
      })
      mocks.findHolder.mockResolvedValue({
        source: "manual",
        originStore: "metaCapi",
        originId: "70",
      })
      mocks.listResendAncestorIds.mockResolvedValue(["70"])

      expect(await actions()).toEqual({
        retry: { allowed: true },
        resend: { allowed: true },
      })
    })

    test("an event that was resent as a copy closes retry only; resend stays open", async () => {
      mocks.readState.mockResolvedValue({
        isDisconnected: false,
        metaResourceId: "page-1",
        orderEventDedup: "perSource",
      })
      mocks.listResendIds.mockResolvedValue(["88"])

      expect(await actions()).toEqual({
        retry: { allowed: false, reason: "resentAsCopy" },
        resend: { allowed: true },
      })
    })

    test("each action keeps its own refusal: a sent event can be resent but not retried", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(
        failedEvent({ capiStatus: "sent", capiError: null }),
      )
      mocks.readState.mockResolvedValue({
        isDisconnected: false,
        metaResourceId: "page-1",
        orderEventDedup: "perSource",
      })

      expect(await actions()).toEqual({
        retry: { allowed: false, reason: "notFailed" },
        resend: { allowed: true },
      })
    })

    test("both closed by their own rules read nothing more", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(
        failedEvent({ capiStatus: "pending", capiError: null }),
      )

      expect(await actions()).toEqual({
        retry: { allowed: false, reason: "notFailed" },
        resend: { allowed: false, reason: "stillSending" },
      })
      expect(mocks.readState).not.toHaveBeenCalled()
    })

    test("a pruned event is for history only, or was replaced by a newer one", async () => {
      mocks.findWorkspaceEvent.mockResolvedValue(null)
      mocks.findByOrigin.mockResolvedValue({
        workspaceId: "1",
        originId: "77",
        channel: "messenger",
        integrationId: "9",
        orderId: "500",
        providerEventName: "Purchase",
      })
      mocks.findHolder.mockResolvedValue(null)
      expect((await actions()).resend).toEqual({
        allowed: false,
        reason: "pastRetryWindow",
      })

      mocks.findHolder.mockResolvedValue({
        source: "manual",
        originStore: "metaCapi",
        originId: "90",
      })
      expect((await actions()).resend).toEqual({
        allowed: false,
        reason: "orderEventSentAgain",
      })
    })
  })
})
