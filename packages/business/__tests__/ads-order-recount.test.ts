import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type FakeOrder = {
  id: string
  workspaceId: string
  contactId: string | null
  contactInboxId: string | null
  inboxId: string | null
  channel: string | null
  source: "manual" | "api" | "webshop" | "shopify" | "woocommerce"
  status: "pending" | "accepted" | "shipped" | "concluded" | "cancelled"
  paymentStatus: "unpaid" | "paid" | "refunded"
  acceptedAt: Date | null
  total: number
  currency: string
  createdAt: Date
}
type FakeTouch = {
  id: string
  contactInboxId: string
  channel: string
  provider: "meta" | "google" | "tiktok"
  occurredAt: Date
  adId: string
  campaignId: string | null
  adGroupId: string | null
}
type FakeFact = Record<string, unknown> & { revision: string }

const NOW = new Date("2026-12-23T12:00:00.000Z")
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const state = vi.hoisted(() => ({
  order: null as FakeOrder | null,
  // The order as a second read sees it, when a writer changed it in between.
  orderOnSecondRead: null as FakeOrder | null,
  readCount: 0,
  // What findCreatedAt reads back: null when the order is gone before the
  // transaction; the text defaults to the order's ISO time.
  createdAtHidden: false,
  createdAtText: null as string | null,
  transactionCount: 0,
  markerReadCount: 0,
  markerWrites: [] as string[],
  touch: null as FakeTouch | null,
  facts: new Map<string, FakeFact>(),
  workspaceWritable: true,
  contactLive: true,
  countedSince: null as string | null,
  winnerCalls: [] as Record<string, unknown>[],
  listedOrderIds: [] as string[],
  listCalls: [] as Record<string, unknown>[],
}))

vi.mock("@chatbotx.io/database/client", async () => {
  const { sql: sqlTag } = await import("drizzle-orm")
  return {
    db: {
      transaction: (run: (tx: unknown) => Promise<void>) => {
        state.transactionCount += 1
        return run({ execute: vi.fn() })
      },
    },
    sql: sqlTag,
  }
})

vi.mock(
  "@chatbotx.io/database/repositories/advertising-attribution-fact",
  () => ({
    NO_ORDER_COLUMNS: {
      orderStatus: null,
      paymentStatus: null,
      orderAcceptedAt: null,
      orderAcceptedAtSource: null,
      value: null,
      currency: null,
    },
    advertisingAttributionFactRepository: {
      findMany: (input: { outcomeType: string; outcomeKeys: string[] }) =>
        Promise.resolve(
          input.outcomeKeys.flatMap((outcomeKey) => {
            const fact = state.facts.get(`${input.outcomeType}|${outcomeKey}`)
            return fact ? [fact] : []
          }),
        ),
      upsert: (payload: Record<string, unknown>) => {
        const key = `${payload.outcomeType}|${payload.outcomeKey}`
        const stored = state.facts.get(key)
        const same =
          stored &&
          Object.entries(payload).every(
            ([field, value]) =>
              JSON.stringify(stored[field]) === JSON.stringify(value),
          )
        if (!same) {
          state.facts.set(key, {
            ...payload,
            revision: String(Number(stored?.revision ?? 0) + 1),
          })
        }
        return Promise.resolve(!same)
      },
    },
  }),
)

vi.mock("@chatbotx.io/database/repositories/instance-setting", () => ({
  instanceSettingRepository: {
    get: () => {
      state.markerReadCount += 1
      return Promise.resolve(state.countedSince ?? undefined)
    },
    getOrCreate: (_key: string, value: string) => {
      state.markerWrites.push(value)
      state.countedSince ??= value
      return Promise.resolve(state.countedSince)
    },
  },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  workspaceRepository: {
    lockWorkspaceForChildWrite: () => Promise.resolve(state.workspaceWritable),
  },
  contactRepository: {
    lockLiveIds: ({ ids }: { ids: string[] }) =>
      Promise.resolve(new Set(state.contactLive ? ids : [])),
  },
  contactInboxRepository: {
    findModelByIdForWorkspace: ({ id }: { id: string }) =>
      Promise.resolve({ id, inboxId: `inbox-of-${id}` }),
  },
  contactReferralEventRepository: {
    findWinningAdTouchForContact: (input: Record<string, unknown>) => {
      state.winnerCalls.push(input)
      return Promise.resolve(state.touch)
    },
  },
  orderRepository: {
    find: () => {
      state.readCount += 1
      return Promise.resolve(
        state.readCount > 1 && state.orderOnSecondRead
          ? state.orderOnSecondRead
          : state.order,
      )
    },
    findCreatedAt: () =>
      Promise.resolve(
        state.order && !state.createdAtHidden
          ? {
              createdAt: state.order.createdAt,
              createdAtText:
                state.createdAtText ?? state.order.createdAt.toISOString(),
            }
          : null,
      ),
    listIdsByContactCreatedBetween: (input: Record<string, unknown>) => {
      state.listCalls.push(input)
      return Promise.resolve(state.listedOrderIds)
    },
  },
}))

const { recountContactOrders, recountOrder } = await import(
  "../src/ads-attribution/order-recount"
)

const WORKSPACE = "ws-1"
const CREATED = new Date(NOW.getTime() - DAY_MS)

const makeOrder = (overrides: Partial<FakeOrder> = {}): FakeOrder => ({
  id: "order-1",
  workspaceId: WORKSPACE,
  contactId: "contact-1",
  contactInboxId: "ci-order",
  inboxId: "inbox-order",
  channel: "webchat",
  source: "manual",
  status: "pending",
  paymentStatus: "unpaid",
  acceptedAt: null,
  total: 49.9,
  currency: "USD",
  createdAt: CREATED,
  ...overrides,
})

const makeTouch = (overrides: Partial<FakeTouch> = {}): FakeTouch => ({
  id: "touch-1",
  contactInboxId: "ci-touch",
  channel: "messenger",
  provider: "meta",
  occurredAt: new Date(CREATED.getTime() - HOUR_MS),
  adId: "ad-1",
  campaignId: "camp-1",
  adGroupId: null,
  ...overrides,
})

const recount = () =>
  recountOrder({ workspaceId: WORKSPACE, orderId: "order-1" })
const fact = () => state.facts.get("orderCreated|order-1")

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  delete process.env.ADS_ATTRIBUTION_FACTS_ENABLED
  state.order = makeOrder()
  state.orderOnSecondRead = null
  state.readCount = 0
  state.createdAtHidden = false
  state.createdAtText = null
  state.transactionCount = 0
  state.markerReadCount = 0
  state.markerWrites = []
  state.touch = makeTouch()
  state.facts = new Map()
  state.workspaceWritable = true
  state.contactLive = true
  state.countedSince = new Date(CREATED.getTime() - HOUR_MS).toISOString()
  state.winnerCalls = []
  state.listedOrderIds = []
  state.listCalls = []
})
afterEach(() => {
  vi.useRealTimers()
  delete process.env.ADS_ATTRIBUTION_FACTS_ENABLED
})

describe("recountOrder credit", () => {
  test("an order is credited to the contact's winning click, on that click's inbox and channel, keeping the order's own chat", async () => {
    await recount()

    expect(fact()).toMatchObject({
      outcomeType: "orderCreated",
      outcomeKey: "order-1",
      outcomeOccurredAt: CREATED,
      state: "attributed",
      network: "meta",
      adKey: "ad-1",
      campaignId: "camp-1",
      referralEventId: "touch-1",
      contactId: "contact-1",
      contactInboxId: "ci-order",
      inboxId: "inbox-of-ci-touch",
      channel: "messenger",
      value: "49.9",
      currency: "USD",
    })
  })

  test("the click is looked up over the contact at the order's creation time", async () => {
    await recount()

    expect(state.winnerCalls).toEqual([
      {
        workspaceId: WORKSPACE,
        contactId: "contact-1",
        at: CREATED.toISOString(),
      },
    ])
  })

  test("the click is looked up at the order's exact stored time, microseconds included", async () => {
    state.createdAtText = "2026-12-22 12:00:00.1239+00"

    await recount()

    expect(state.winnerCalls[0]).toMatchObject({
      at: "2026-12-22 12:00:00.1239+00",
    })
  })

  test("with no click the order is organic on its own inbox and channel", async () => {
    state.touch = null

    await recount()

    expect(fact()).toMatchObject({
      state: "organic",
      network: null,
      referralEventId: null,
      inboxId: "inbox-order",
      channel: "webchat",
    })
  })

  test("a late click re-credits the order and revises the fact", async () => {
    state.touch = null
    await recount()
    expect(fact()).toMatchObject({ state: "organic", revision: "1" })

    state.touch = makeTouch()
    await recount()

    expect(fact()).toMatchObject({ state: "attributed", revision: "2" })
  })

  test("a recount that decides nothing new writes no revision", async () => {
    await recount()
    await recount()

    expect(fact()?.revision).toBe("1")
  })
})

describe("recountOrder acceptance and state", () => {
  test("a local order accepted by a transition keeps its time with the order-event source", async () => {
    const acceptedAt = new Date(CREATED.getTime() + HOUR_MS)
    state.order = makeOrder({ status: "accepted", acceptedAt })

    await recount()

    expect(fact()).toMatchObject({
      orderStatus: "accepted",
      orderAcceptedAt: acceptedAt,
      orderAcceptedAtSource: "orderEvent",
    })
  })

  test.each([
    "shopify",
    "woocommerce",
  ] as const)("a %s order has no acceptance evidence: the store's sync time is not kept", async (source) => {
    state.order = makeOrder({
      source,
      status: "shipped",
      acceptedAt: new Date(CREATED.getTime() + HOUR_MS),
    })

    await recount()

    expect(fact()).toMatchObject({
      orderStatus: "shipped",
      orderAcceptedAt: null,
      orderAcceptedAtSource: null,
    })
  })

  test("cancelling an order revises its status", async () => {
    state.order = makeOrder({
      status: "accepted",
      acceptedAt: new Date(CREATED.getTime() + HOUR_MS),
    })
    await recount()

    state.order = makeOrder({
      status: "cancelled",
      acceptedAt: new Date(CREATED.getTime() + HOUR_MS),
    })
    await recount()

    expect(fact()).toMatchObject({ orderStatus: "cancelled", revision: "2" })
  })

  test("a refund alone is stored, and taking it back restores the payment status", async () => {
    state.order = makeOrder({ paymentStatus: "paid" })
    await recount()

    state.order = makeOrder({ paymentStatus: "refunded" })
    await recount()
    expect(fact()).toMatchObject({ paymentStatus: "refunded", revision: "2" })

    state.order = makeOrder({ paymentStatus: "paid" })
    await recount()
    expect(fact()).toMatchObject({ paymentStatus: "paid", revision: "3" })
  })

  test("a changed total or currency replaces the stored value", async () => {
    await recount()

    state.order = makeOrder({ total: 60, currency: "VND" })
    await recount()

    expect(fact()).toMatchObject({ value: "60", currency: "VND" })
  })
})

describe("recountOrder retraction", () => {
  const credited = async () => {
    await recount()
    expect(fact()).toMatchObject({ state: "attributed" })
  }

  test("a deleted order retracts its fact", async () => {
    await credited()

    state.order = null
    await recount()

    expect(fact()).toMatchObject({ state: "retracted", revision: "2" })
  })

  test("an order that lost its contact retracts its fact", async () => {
    await credited()

    state.order = makeOrder({ contactId: null })
    await recount()

    expect(fact()).toMatchObject({ state: "retracted" })
  })

  test("a deleted order whose fact's contact is gone is not retracted, so no row comes back for it", async () => {
    await credited()
    const before = fact()

    state.order = null
    state.contactLive = false
    await recount()

    expect(fact()).toBe(before)
  })

  test("a deleted order that never had a fact leaves none", async () => {
    state.order = null

    await recount()

    expect(fact()).toBeUndefined()
  })

  test("a retracted fact is credited again when the order is back with a contact", async () => {
    await credited()
    state.order = makeOrder({ contactId: null })
    await recount()

    state.order = makeOrder()
    await recount()

    expect(fact()).toMatchObject({ state: "attributed", revision: "3" })
  })

  test("a retracted fact keeps what it was credited with", async () => {
    await credited()

    state.order = null
    await recount()

    expect(fact()).toMatchObject({
      network: "meta",
      referralEventId: "touch-1",
      value: "49.9",
    })
  })
})

describe("recountOrder coverage and guards", () => {
  test("the first recount records when orders started being counted, and counts the order that queued it", async () => {
    state.countedSince = null
    vi.setSystemTime(new Date(CREATED.getTime() + 30 * 1000))

    await recount()

    expect(state.markerWrites).toEqual([
      new Date(CREATED.getTime() + 30 * 1000).toISOString(),
    ])
    expect(fact()).toMatchObject({ state: "attributed" })
  })

  test("the first recount skips an order stored well before it ran", async () => {
    state.countedSince = null

    await recount()

    expect(state.markerWrites).toHaveLength(1)
    expect(fact()).toBeUndefined()
  })

  test("a recorded marker is only read, never written again", async () => {
    await recount()
    await recount()

    expect(state.markerWrites).toEqual([])
    expect(state.markerReadCount).toBe(2)
  })

  test("an order created before counting started is skipped", async () => {
    state.countedSince = new Date(
      CREATED.getTime() + 10 * 60 * 1000,
    ).toISOString()

    await recount()

    expect(fact()).toBeUndefined()
  })

  test("an order stored a moment before the first change was seen still counts", async () => {
    state.countedSince = new Date(CREATED.getTime() + 30 * 1000).toISOString()

    await recount()

    expect(fact()).toMatchObject({ state: "attributed" })
  })

  test("an order past retention is never recorded", async () => {
    state.order = makeOrder({ createdAt: new Date("2024-01-01T00:00:00.000Z") })
    state.countedSince = "2023-01-01T00:00:00.000Z"

    await recount()

    expect(fact()).toBeUndefined()
  })

  test("an order too old to count opens no transaction and takes no lock", async () => {
    state.order = makeOrder({ createdAt: new Date("2024-01-01T00:00:00.000Z") })
    state.countedSince = "2023-01-01T00:00:00.000Z"

    await recount()

    expect(state.transactionCount).toBe(0)
    expect(state.readCount).toBe(0)
  })

  test("an order that appeared after the unlocked read throws, so the job retries", async () => {
    state.createdAtHidden = true

    await expect(recount()).rejects.toThrow("appeared")
    expect(fact()).toBeUndefined()
  })

  test("a workspace being purged is left alone", async () => {
    state.workspaceWritable = false

    await recount()

    expect(fact()).toBeUndefined()
    expect(state.readCount).toBe(0)
  })

  test("a contact that is gone writes nothing", async () => {
    state.contactLive = false

    await recount()

    expect(fact()).toBeUndefined()
  })

  test("an order that changed contact under the job throws, so the job retries", async () => {
    state.orderOnSecondRead = makeOrder({ contactId: "contact-2" })
    state.readCount = 0

    await expect(recount()).rejects.toThrow("changed contact")
  })

  test("the kill switch stops the job", async () => {
    process.env.ADS_ATTRIBUTION_FACTS_ENABLED = "false"

    await recount()

    expect(fact()).toBeUndefined()
    expect(state.readCount).toBe(0)
  })
})

describe("recountContactOrders", () => {
  const job = {
    workspaceId: WORKSPACE,
    contactId: "contact-1",
    from: "2026-12-20T00:00:00.000Z",
    to: "2026-12-27T00:00:00.000Z",
  }

  test("recounts each order of the range and is done when the page is not full", async () => {
    state.listedOrderIds = ["order-1"]

    const cursor = await recountContactOrders(job)

    expect(cursor).toBeNull()
    expect(fact()).toMatchObject({ state: "attributed" })
    expect(state.listCalls[0]).toMatchObject({
      workspaceId: WORKSPACE,
      contactId: "contact-1",
      from: new Date(job.from),
      to: new Date(job.to),
      afterId: undefined,
    })
  })

  test("a full page resolves the cursor of the next one and resumes after it", async () => {
    state.listedOrderIds = Array.from({ length: 50 }, () => "order-1")

    const cursor = await recountContactOrders(job)
    state.listedOrderIds = []
    await recountContactOrders({ ...job, cursor: cursor ?? undefined })

    expect(cursor).toEqual({ orderId: "order-1" })
    expect(state.listCalls[1]).toMatchObject({ afterId: "order-1" })
  })

  test("the marker is read once for the whole page", async () => {
    state.listedOrderIds = ["order-1", "order-1", "order-1"]

    await recountContactOrders(job)

    expect(state.markerReadCount).toBe(1)
  })

  test("a contact orders job that runs first records the marker", async () => {
    state.countedSince = null

    await recountContactOrders(job)

    expect(state.markerWrites).toHaveLength(1)
  })

  test("the kill switch lists nothing", async () => {
    process.env.ADS_ATTRIBUTION_FACTS_ENABLED = "false"

    expect(await recountContactOrders(job)).toBeNull()
    expect(state.listCalls).toEqual([])
    expect(state.markerReadCount).toBe(0)
  })
})
