import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  countInWorkspace: vi.fn(),
  lockCreation: vi.fn(),
  insertLink: vi.fn(),
  listLinks: vi.fn(),
  findLink: vi.fn(),
  updateLink: vi.fn(),
  deleteLink: vi.fn(),
  insertCost: vi.fn(),
  listCosts: vi.fn(),
  deleteCost: vi.fn(),
  findInbox: vi.fn(),
  listInboxes: vi.fn(),
  recordTouches: vi.fn(),
  enqueueRecount: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (run: (tx: unknown) => unknown) => run({ marker: "tx" }) },
  isUniqueViolationError: (error: unknown, constraint?: string) =>
    error instanceof Error && error.message === `unique:${constraint}`,
}))
vi.mock("@chatbotx.io/database/repositories/ads-tracking-link", () => ({
  adsTrackingLinkRepository: {
    countInWorkspace: mocks.countInWorkspace,
    lockCreation: mocks.lockCreation,
    insert: mocks.insertLink,
    list: mocks.listLinks,
    find: mocks.findLink,
    update: mocks.updateLink,
    delete: mocks.deleteLink,
  },
  adsCostEntryRepository: {
    insert: mocks.insertCost,
    list: mocks.listCosts,
    delete: mocks.deleteCost,
  },
}))
vi.mock("../src/inbox/service", () => ({
  inboxService: {
    findWithIntegrations: mocks.findInbox,
    listWithIntegrationsByWorkspace: mocks.listInboxes,
  },
}))
vi.mock("../src/contact-referral-event/service", () => ({
  contactReferralEventService: { recordTouches: mocks.recordTouches },
}))
vi.mock("../src/ads-attribution/recount-enqueue", () => ({
  enqueueAdsAttributionRecountForTouches: mocks.enqueueRecount,
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}))

const { adsTrackingLinkService } = await import(
  "../src/ads-tracking-link/service"
)
const { costInRange } = await import("../src/ads-tracking-link/cost-split")
const { createCostEntryInputSchema } = await import(
  "../src/ads-tracking-link/schema"
)

const NOW = new Date("2026-12-01T00:00:00Z")
const REF = /^at_/
const MESSENGER_LINK = /^https:\/\/m\.me\/page-1\?ref=at_/
const linkRow = (overrides: Record<string, unknown> = {}) => ({
  id: "77",
  workspaceId: "1",
  inboxId: "9",
  network: "zalo",
  name: "Banner Zalo",
  campaignName: null,
  createdById: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
})
const messengerInbox = {
  id: "9",
  name: "Shop",
  workspaceId: "1",
  sourceId: "page-1",
  channel: "messenger",
}
const costRow = (overrides: Record<string, unknown> = {}) => ({
  id: "5",
  workspaceId: "1",
  trackingLinkId: "77",
  fromDate: "2026-12-10",
  toDate: "2026-12-16",
  amountMinor: 700_000n,
  currency: "VND",
  createdById: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.countInWorkspace.mockResolvedValue(0)
  mocks.findInbox.mockResolvedValue(messengerInbox)
  mocks.insertLink.mockResolvedValue(linkRow())
  mocks.findLink.mockResolvedValue(linkRow())
  mocks.listCosts.mockResolvedValue([])
  mocks.insertCost.mockImplementation(async (values) => costRow(values))
  mocks.recordTouches.mockResolvedValue([])
})

describe("adsTrackingLinkService.create", () => {
  test("returns the link with its URL and ad key; an API write has no member", async () => {
    const link = await adsTrackingLinkService.create(
      { workspaceId: "1", name: "Banner Zalo", network: "zalo", inboxId: "9" },
      { userId: null },
    )

    expect(link).toMatchObject({
      id: "77",
      network: "zalo",
      adKey: "at:77",
      ref: expect.stringMatching(REF),
      url: expect.stringMatching(MESSENGER_LINK),
      channel: "messenger",
    })
    expect(mocks.insertLink).toHaveBeenCalledWith(
      expect.objectContaining({ createdById: null, campaignName: null }),
      { marker: "tx" },
    )
  })

  test("concurrent creates at 499 links: the per-workspace lock lets only one pass the 500 cap", async () => {
    // A stand-in for `pg_advisory_xact_lock`: one holder per workspace until
    // its transaction ends.
    const rows: string[] = Array.from({ length: 499 }, (_, i) => String(i))
    const releaseAfterInsert: Array<() => void> = []
    let held: Promise<void> = Promise.resolve()
    mocks.lockCreation.mockImplementation(() => {
      const previous = held
      let release = (): void => undefined
      held = new Promise<void>((resolve) => {
        release = resolve
      })
      releaseAfterInsert.push(release)
      return previous
    })
    mocks.countInWorkspace.mockImplementation(async () => {
      // The count sees the rows committed when it starts, as a query would.
      const seen = rows.length
      await new Promise((resolve) => setTimeout(resolve, 1))
      return seen
    })
    mocks.insertLink.mockImplementation(() => {
      rows.push("new")
      return Promise.resolve(linkRow())
    })
    const createOne = (name: string) =>
      adsTrackingLinkService
        .create(
          { workspaceId: "1", name, network: "zalo", inboxId: "9" },
          { userId: null },
        )
        .finally(() => releaseAfterInsert.shift()?.())

    const results = await Promise.allSettled([
      createOne("First"),
      createOne("Second"),
    ])

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "trackingLinkLimit" },
    })
    expect(rows).toHaveLength(500)
  })

  test("an inbox that cannot carry a ref is refused before anything is written (link-moi-2)", async () => {
    for (const inbox of [
      { ...messengerInbox, channel: "zalo" },
      { ...messengerInbox, channel: "webchat" },
      // A Telegram inbox whose bot name is unknown cannot build a link.
      { ...messengerInbox, channel: "telegram" },
    ]) {
      mocks.findInbox.mockResolvedValueOnce(inbox)
      await expect(
        adsTrackingLinkService.create(
          { workspaceId: "1", name: "A", network: "zalo", inboxId: "9" },
          { userId: "u1" },
        ),
      ).rejects.toMatchObject({ code: "trackingLinkChannelUnsupported" })
    }
    expect(mocks.insertLink).not.toHaveBeenCalled()
  })

  test("a Telegram Ads link must open a Telegram bot: any other inbox is refused", async () => {
    mocks.findInbox.mockResolvedValueOnce(messengerInbox)
    await expect(
      adsTrackingLinkService.create(
        { workspaceId: "1", name: "A", network: "telegram", inboxId: "9" },
        { userId: "u1" },
      ),
    ).rejects.toMatchObject({
      code: "trackingLinkTelegramNeedsBot",
      httpStatusCode: 422,
    })
    expect(mocks.insertLink).not.toHaveBeenCalled()

    mocks.findInbox.mockResolvedValueOnce({
      ...messengerInbox,
      channel: "telegram",
      integrationTelegram: { name: "acme_bot" },
    })
    mocks.insertLink.mockResolvedValueOnce(linkRow({ network: "telegram" }))
    await expect(
      adsTrackingLinkService.create(
        { workspaceId: "1", name: "A", network: "telegram", inboxId: "9" },
        { userId: "u1" },
      ),
    ).resolves.toMatchObject({ network: "telegram", channel: "telegram" })
  })

  test("an inbox of another workspace is not found; a taken name is a conflict", async () => {
    mocks.findInbox.mockResolvedValueOnce(undefined)
    await expect(
      adsTrackingLinkService.create(
        { workspaceId: "1", name: "A", network: "zalo", inboxId: "9" },
        { userId: "u1" },
      ),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
    expect(mocks.findInbox).toHaveBeenCalledWith({
      where: { id: "9", workspaceId: "1" },
    })

    mocks.insertLink.mockRejectedValueOnce(
      new Error("unique:AdsTrackingLink_workspaceId_name_key"),
    )
    await expect(
      adsTrackingLinkService.create(
        { workspaceId: "1", name: "A", network: "zalo", inboxId: "9" },
        { userId: "u1" },
      ),
    ).rejects.toMatchObject({ code: "trackingLinkNameTaken" })
  })
})

describe("cost entries", () => {
  const entry = (overrides: Record<string, unknown> = {}) => ({
    workspaceId: "1",
    trackingLinkId: "77",
    fromDate: "2026-12-10",
    toDate: "2026-12-16",
    amount: "700000",
    currency: "VND",
    ...overrides,
  })

  test("stores the amount in minor units under the locked link", async () => {
    const created = await adsTrackingLinkService.createCostEntry(
      entry({ amount: "12.5", currency: "USD" }),
      { userId: "u1" },
    )

    expect(mocks.findLink).toHaveBeenCalledWith(
      { workspaceId: "1", id: "77", lock: true },
      { marker: "tx" },
    )
    expect(mocks.insertCost).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 1250n, createdById: "u1" }),
      { marker: "tx" },
    )
    expect(created.amount).toBe("12.5")
  })

  test("an entry overlapping a day of another entry of the link is refused", async () => {
    mocks.listCosts.mockResolvedValue([costRow()])
    await expect(
      adsTrackingLinkService.createCostEntry(
        entry({ fromDate: "2026-12-16", toDate: "2026-12-20" }),
        { userId: null },
      ),
    ).rejects.toMatchObject({ code: "costEntryOverlap", httpStatusCode: 409 })

    // The next day is fine.
    await adsTrackingLinkService.createCostEntry(
      entry({ fromDate: "2026-12-17", toDate: "2026-12-20" }),
      { userId: null },
    )
    expect(mocks.insertCost).toHaveBeenCalledTimes(1)
  })

  test("two currencies on one link are refused (link-phi-2)", async () => {
    mocks.listCosts.mockResolvedValue([costRow()])
    await expect(
      adsTrackingLinkService.createCostEntry(
        entry({
          fromDate: "2027-01-01",
          toDate: "2027-01-02",
          currency: "USD",
        }),
        { userId: null },
      ),
    ).rejects.toMatchObject({ code: "costEntryCurrencyMismatch" })
  })

  test("bad dates, too many decimals and a link of another workspace are refused", async () => {
    await expect(
      adsTrackingLinkService.createCostEntry(
        entry({ fromDate: "2026-12-10", toDate: "2026-12-09" }),
        { userId: null },
      ),
    ).rejects.toMatchObject({ code: "costEntryInvalidDates" })
    await expect(
      adsTrackingLinkService.createCostEntry(
        entry({ fromDate: "2026-01-01", toDate: "2027-01-02" }),
        { userId: null },
      ),
    ).rejects.toMatchObject({ code: "costEntryInvalidDates" })
    await expect(
      adsTrackingLinkService.createCostEntry(entry({ amount: "10.5" }), {
        userId: null,
      }),
    ).rejects.toMatchObject({ code: "costEntryInvalidAmount" })
    mocks.findLink.mockResolvedValueOnce(null)
    await expect(
      adsTrackingLinkService.createCostEntry(entry(), { userId: null }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mocks.insertCost).not.toHaveBeenCalled()
  })

  test("split evenly, the remainder on the last day (link-phi-1)", () => {
    const entry7 = {
      fromDate: "2026-12-10",
      toDate: "2026-12-16",
      amountMinor: 700_000n,
    }
    expect(
      costInRange(entry7, { firstDay: "2026-12-12", lastDay: "2026-12-12" }),
    ).toBe(100_000n)
    const entry3 = {
      fromDate: "2026-12-01",
      toDate: "2026-12-03",
      amountMinor: 1_000_000n,
    }
    expect(
      costInRange(entry3, { firstDay: "2026-12-01", lastDay: "2026-12-02" }),
    ).toBe(666_666n)
    expect(
      costInRange(entry3, { firstDay: "2026-12-03", lastDay: "2026-12-31" }),
    ).toBe(333_334n)
    expect(
      costInRange(entry3, { firstDay: "2026-11-01", lastDay: "2026-12-31" }),
    ).toBe(1_000_000n)
    expect(
      costInRange(entry3, { firstDay: "2026-12-04", lastDay: "2026-12-31" }),
    ).toBe(0n)
  })

  test("report links carry their range cost; a link without one has none", async () => {
    mocks.listLinks.mockResolvedValue([
      linkRow(),
      linkRow({ id: "78", network: "line" }),
      linkRow({ id: "79", network: "telegram" }),
    ])
    mocks.listCosts.mockResolvedValue([costRow()])

    const rows = await adsTrackingLinkService.listReportLinks({
      workspaceId: "1",
      networks: ["zalo", "line"],
      firstDay: "2026-12-12",
      lastDay: "2026-12-12",
    })

    expect(rows.map(({ link, cost }) => [link.id, cost])).toEqual([
      ["77", { currency: "VND", amountMinor: 100_000n }],
      ["78", null],
    ])
  })
})

describe("adsTrackingLinkService.recordClick", () => {
  const click = {
    workspaceId: "1",
    contactId: "c1",
    contactInboxId: "ci1",
    inboxId: "9",
    channel: "messenger",
    trackingLinkId: "77",
    ref: "at_x",
    occurredAt: NOW,
    eventKey: "m1",
  }

  test("logs an `ad` touch of the link's network with the ad key `at:<id>`, then recounts", async () => {
    await adsTrackingLinkService.recordClick(click)

    expect(mocks.findLink).toHaveBeenCalledWith({ workspaceId: "1", id: "77" })
    const [input] = mocks.recordTouches.mock.calls[0] ?? []
    expect(input).toMatchObject({
      workspaceId: "1",
      contactInboxId: "ci1",
      channel: "messenger",
      touches: [
        {
          provider: "zalo",
          adId: "at:77",
          campaignId: null,
          clickIdType: null,
          ref: "at_x",
          occurredAt: NOW,
          dedupKey: "link:77:m1",
          metadata: { adTitle: "Banner Zalo" },
        },
      ],
    })
    expect(mocks.enqueueRecount).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxId: "ci1" }),
    )
  })

  test("a ref that arrives on another inbox of the workspace (or the webchat) logs nothing", async () => {
    await adsTrackingLinkService.recordClick({ ...click, inboxId: "10" })
    await adsTrackingLinkService.recordClick({
      ...click,
      inboxId: "11",
      channel: "webchat",
    })

    expect(mocks.recordTouches).not.toHaveBeenCalled()
    expect(mocks.enqueueRecount).not.toHaveBeenCalled()
  })

  test("a link of another workspace, a deleted one or an out-of-range id logs nothing", async () => {
    mocks.findLink.mockResolvedValueOnce(null)
    await adsTrackingLinkService.recordClick(click)
    await adsTrackingLinkService.recordClick({
      ...click,
      trackingLinkId: "99999999999999999999999",
    })

    expect(mocks.recordTouches).not.toHaveBeenCalled()
    expect(mocks.enqueueRecount).not.toHaveBeenCalled()
  })
})

describe("createCostEntryInputSchema", () => {
  const valid = {
    trackingLinkId: "77",
    fromDate: "2026-02-01",
    toDate: "2026-02-28",
    amount: "700000",
    currency: "VND",
  }

  test("refuses a day that does not exist, which Date.parse would roll over", () => {
    expect(createCostEntryInputSchema.safeParse(valid).success).toBe(true)
    expect(
      createCostEntryInputSchema.safeParse({ ...valid, toDate: "2026-02-30" })
        .success,
    ).toBe(false)
    expect(
      createCostEntryInputSchema.safeParse({ ...valid, fromDate: "2026-04-31" })
        .success,
    ).toBe(false)
  })

  test("refuses three letters that are no ISO 4217 currency", () => {
    expect(
      createCostEntryInputSchema.safeParse({ ...valid, currency: "USD" })
        .success,
    ).toBe(true)
    expect(
      createCostEntryInputSchema.safeParse({ ...valid, currency: "ABC" })
        .success,
    ).toBe(false)
  })
})
