import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  historyList: vi.fn(),
  inFlightMeta: vi.fn(),
  inFlightAds: vi.fn(),
  googleList: vi.fn(),
  listByInboxIds: vi.fn(),
  findByOrigin: vi.fn(),
  findWorkspace: vi.fn(),
  resolveLinks: vi.fn(),
  resolveLabels: vi.fn(),
  findIdsByKeyword: vi.fn(),
  findIdByNumber: vi.fn(),
  metaFind: vi.fn(),
  adsFind: vi.fn(),
  googleFind: vi.fn(),
  tiktokList: vi.fn(),
  tiktokFind: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  conversionEventRepository: {
    listKeyset: mocks.historyList,
    listInFlightMetaCapi: mocks.inFlightMeta,
    listInFlightAdsConversion: mocks.inFlightAds,
    findByOrigin: mocks.findByOrigin,
    resolveLinks: mocks.resolveLinks,
    resolveLabels: mocks.resolveLabels,
  },
  contactRepository: { findIdsByKeyword: mocks.findIdsByKeyword },
  orderRepository: { findIdByNumber: mocks.findIdByNumber },
  googleAdsConversionEventRepository: {
    listKeyset: mocks.googleList,
    findWorkspaceEvent: mocks.googleFind,
  },
  metaCapiDestinationRepository: { listByInboxIds: mocks.listByInboxIds },
  metaCapiEventRepository: { findWorkspaceEvent: mocks.metaFind },
  adsConversionEventRepository: { findWorkspaceEvent: mocks.adsFind },
  tiktokEventsRepository: {
    listKeyset: mocks.tiktokList,
    findEvent: mocks.tiktokFind,
  },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: mocks.findWorkspace },
}))
vi.mock("../src/google-ads/stats", () => ({ getGoogleAdsDayCounts: vi.fn() }))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: {},
}))
vi.mock("../src/platform-credential/service", () => ({
  platformCredentialService: {},
}))
vi.mock("../src/google-ads/owner", () => ({
  resolveCredentialOwnerIdForWorkspace: vi.fn(),
}))

const { conversionsService } = await import("../src/conversions/service")
const { listConversionEventsInput } = await import("../src/conversions/schema")

type ListEventsInput = Omit<
  Parameters<typeof conversionsService.listEvents>[0],
  "includeEmailAndPhone"
> & { includeEmailAndPhone?: boolean }

/** `listEvents` with the caller's email and phone access spelled out (the service requires it). */
const listEvents = (input: ListEventsInput) =>
  conversionsService.listEvents({ includeEmailAndPhone: true, ...input })

type Row = { id: string; occurredAt: Date }

const noLabels = {
  destinations: {},
  contacts: {},
  contactInboxes: {},
  rules: {},
  flows: {},
  imports: {},
  users: {},
}

const at = (iso: string) => new Date(iso)
const NOW = at("2026-12-04T12:00:00.000Z")

/** A history row: `ConversionEvent` shape, with the id the working row also gets. */
const historyRow = (row: Row, overrides: object = {}) => ({
  id: row.id,
  occurredAt: row.occurredAt,
  workspaceId: "1",
  originStore: "metaCapi",
  originId: row.id.replace("mc_", ""),
  platform: "meta",
  destinationKey: "meta:messenger:5",
  channel: "messenger",
  event: "purchase",
  providerEventName: "Purchase",
  source: "flow",
  rawSource: "flowStep",
  status: "sent",
  statusReason: null,
  value: null,
  currency: null,
  contactId: null,
  contactInboxId: null,
  matchedAs: null,
  orderId: null,
  externalOrderId: null,
  importId: null,
  importRow: null,
  ruleId: null,
  flowId: null,
  createdById: null,
  resendOfId: null,
  isTest: false,
  attempts: 1,
  adId: null,
  referralId: null,
  recordedAt: row.occurredAt,
  sentAt: null,
  errorCode: null,
  products: null,
  ...overrides,
})

const metaWorking = (row: Row) => ({
  event: {
    id: row.id.replace("mc_", ""),
    workspaceId: "1",
    channel: "messenger",
    integrationId: "9",
    contactInboxId: null,
    eventName: "Purchase",
    currency: null,
    value: null,
    orderId: null,
    importId: null,
    createdById: null,
    resendOfEventId: null,
    contents: null,
    source: "flowStep",
    occurredAt: row.occurredAt,
    createdAt: row.occurredAt,
    capiStatus: "pending",
    capiSentAt: null,
    capiError: null,
    attempt: 0,
  },
  inboxId: "5",
  contactId: null,
})

const googleRow = (row: Row) => ({
  id: row.id.replace("ga_", ""),
  integrationGoogleAdsId: "3",
  channel: "webchat",
  conversionActionId: "10",
  conversionActionName: "Purchase",
  source: "flowStep",
  status: "processed",
  value: null,
  currency: null,
  contactInboxId: null,
  attempt: 1,
  occurredAt: row.occurredAt,
  createdAt: row.occurredAt,
  sentAt: row.occurredAt,
  failureStage: null,
})

/** Fake stores that honor `after`, `limit` and the order the SQL gives (newest first, ties by id in code-unit order). */
const stores = (input: { history: Row[]; inFlight: Row[]; google: Row[] }) => {
  const page = <T extends Row>(
    rows: T[],
    args: { after?: Row; limit: number },
    idOf: (row: T) => string,
  ) =>
    [...rows]
      .sort(
        (a, b) =>
          b.occurredAt.getTime() - a.occurredAt.getTime() ||
          (idOf(a) < idOf(b) ? 1 : -1),
      )
      .filter(
        (row) =>
          !args.after ||
          row.occurredAt < args.after.occurredAt ||
          (row.occurredAt.getTime() === args.after.occurredAt.getTime() &&
            idOf(row) < args.after.id),
      )
      .slice(0, args.limit)
  mocks.historyList.mockImplementation(async (args) =>
    page(input.history, args, (row) => row.id).map((row) => historyRow(row)),
  )
  mocks.inFlightMeta.mockImplementation(async (args) =>
    page(input.inFlight, args, (row) => row.id).map(metaWorking),
  )
  mocks.inFlightAds.mockResolvedValue([])
  mocks.googleList.mockImplementation(async (args) =>
    page(input.google, args, (row) => row.id).map(googleRow),
  )
}

const ids = (items: { id: string }[]) => items.map((item) => item.id)

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ now: NOW })
  mocks.resolveLabels.mockResolvedValue(noLabels)
  mocks.tiktokList.mockResolvedValue([])
})

describe("listEvents merge", () => {
  test("orders all three stores by (occurredAt, id) descending, equal timestamps by id", async () => {
    const same = at("2026-12-03T10:00:00.000Z")
    stores({
      history: [{ id: "mc_9", occurredAt: same }],
      inFlight: [{ id: "mc_10", occurredAt: same }],
      google: [
        { id: "ga_4", occurredAt: same },
        { id: "ga_7", occurredAt: at("2026-12-03T11:00:00.000Z") },
      ],
    })

    const page = await listEvents({ workspaceId: "1" })

    expect(ids(page.items)).toEqual(["ga_7", "mc_9", "mc_10", "ga_4"])
    expect(page.nextCursor).toBeNull()
  })

  test("an event in two stores at once (terminal write between the reads) is returned once, as the history row", async () => {
    const time = at("2026-12-03T10:00:00.000Z")
    stores({
      history: [{ id: "mc_1", occurredAt: time }],
      inFlight: [{ id: "mc_1", occurredAt: time }],
      google: [],
    })

    const page = await listEvents({ workspaceId: "1" })

    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ id: "mc_1", status: "sent" })
  })

  test("a retried event shows its newer in-flight generation, not the stale failed history row", async () => {
    const row = { id: "mc_1", occurredAt: at("2026-12-03T10:00:00.000Z") }
    stores({ history: [], inFlight: [], google: [] })
    mocks.historyList.mockResolvedValue([
      historyRow(row, { status: "failed", attempts: 1 }),
    ])
    const working = metaWorking(row)
    mocks.inFlightMeta.mockResolvedValue([
      { ...working, event: { ...working.event, attempt: 2 } },
    ])

    const page = await listEvents({ workspaceId: "1" })

    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      id: "mc_1",
      status: "queued",
      attempts: 2,
    })
  })

  test("reads the in-flight store before history, so the commit gap never hides an event", async () => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({ workspaceId: "1" })

    expect(mocks.inFlightMeta.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.historyList.mock.invocationCallOrder[0] as number,
    )
  })

  test("reads each store once per page, one position for all of them", async () => {
    stores({
      history: [1, 2, 3].map((n) => ({
        id: `mc_${n}`,
        occurredAt: at(`2026-12-03T0${n}:00:00.000Z`),
      })),
      inFlight: [],
      google: [],
    })

    const first = await listEvents({
      workspaceId: "1",
      limit: 2,
    })
    await listEvents({
      workspaceId: "1",
      limit: 2,
      cursor: first.nextCursor ?? "",
    })

    expect(mocks.historyList).toHaveBeenCalledTimes(2)
    expect(mocks.inFlightMeta).toHaveBeenCalledTimes(2)
    expect(mocks.googleList).toHaveBeenCalledTimes(2)
    const after = {
      occurredAt: first.items[1]?.occurredAt,
      id: first.items[1]?.id,
    }
    for (const mock of [
      mocks.historyList,
      mocks.inFlightMeta,
      mocks.googleList,
    ]) {
      expect(mock.mock.calls[1]?.[0]).toMatchObject({ after, limit: 3 })
    }
  })

  test("pages through every event exactly once, across stores and ties", async () => {
    const times = [
      "2026-12-03T05:00:00.000Z",
      "2026-12-03T04:00:00.000Z",
      "2026-12-03T04:00:00.000Z",
      "2026-12-03T03:00:00.000Z",
    ]
    stores({
      history: times.map((time, index) => ({
        id: `mc_${index + 1}`,
        occurredAt: at(time),
      })),
      inFlight: [{ id: "mc_100", occurredAt: at("2026-12-03T04:00:00.000Z") }],
      google: [
        { id: "ga_1", occurredAt: at("2026-12-03T05:00:00.000Z") },
        { id: "ga_2", occurredAt: at("2026-12-03T03:00:00.000Z") },
      ],
    })

    const seen: string[] = []
    let cursor: string | undefined
    for (let guard = 0; guard < 10; guard++) {
      const page = await listEvents({
        workspaceId: "1",
        limit: 2,
        cursor,
      })
      seen.push(...ids(page.items))
      if (!page.nextCursor) {
        break
      }
      cursor = page.nextCursor
    }

    expect(seen).toHaveLength(7)
    expect(new Set(seen).size).toBe(7)
    const all = await listEvents({
      workspaceId: "1",
      limit: 100,
    })
    expect(seen).toEqual(ids(all.items))
  })

  test("an event that moves from in-flight to history between two pages appears once, with no gap", async () => {
    const live = { id: "mc_50", occurredAt: at("2026-12-03T09:00:00.000Z") }
    const older = [1, 2, 3].map((n) => ({
      id: `mc_${n}`,
      occurredAt: at(`2026-12-03T0${n}:00:00.000Z`),
    }))
    stores({ history: older, inFlight: [live], google: [] })

    const first = await listEvents({
      workspaceId: "1",
      limit: 2,
    })
    expect(ids(first.items)).toEqual(["mc_50", "mc_3"])

    // The event finishes: history now holds it, the in-flight store no longer does.
    stores({ history: [live, ...older], inFlight: [], google: [] })
    const second = await listEvents({
      workspaceId: "1",
      limit: 2,
      cursor: first.nextCursor ?? "",
    })

    expect(ids(second.items)).toEqual(["mc_2", "mc_1"])
    expect(ids([...first.items, ...second.items])).not.toContain(undefined)
  })

  test("an exhausted store contributes nothing and does not stop the others", async () => {
    stores({
      history: [],
      inFlight: [],
      google: [1, 2, 3].map((n) => ({
        id: `ga_${n}`,
        occurredAt: at(`2026-12-03T0${n}:00:00.000Z`),
      })),
    })

    const page = await listEvents({
      workspaceId: "1",
      limit: 2,
    })

    expect(ids(page.items)).toEqual(["ga_3", "ga_2"])
    expect(page.nextCursor).not.toBeNull()
  })
})

describe("listEvents filters and cursor", () => {
  test("a non-queued status skips the in-flight store; a platform or event filter skips Google", async () => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({ workspaceId: "1", status: "sent" })
    expect(mocks.inFlightMeta).not.toHaveBeenCalled()
    expect(mocks.historyList).toHaveBeenCalledTimes(1)

    await listEvents({ workspaceId: "1", platform: "meta" })
    await listEvents({ workspaceId: "1", event: "purchase" })
    expect(mocks.googleList).toHaveBeenCalledTimes(1)

    await listEvents({
      workspaceId: "1",
      platform: "google",
    })
    expect(mocks.historyList).toHaveBeenCalledTimes(3)
  })

  test("a Meta event name is normalized, and an inbox destination is resolved once", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.listByInboxIds.mockResolvedValue([
      { channel: "messenger", integrationId: "9", inboxId: "5" },
    ])

    await listEvents({
      workspaceId: "1",
      event: "Purchase",
      destinationKey: "meta:messenger:5",
    })

    expect(mocks.listByInboxIds).toHaveBeenCalledTimes(1)
    expect(mocks.historyList.mock.calls[0]?.[0]).toMatchObject({
      event: "purchase",
      destinationKeys: ["meta:messenger:5"],
    })
    expect(mocks.inFlightMeta.mock.calls[0]?.[0]).toMatchObject({
      integrations: [{ channel: "messenger", integrationId: "9" }],
      eventNames: ["Purchase"],
    })
  })

  test("the lead event covers a chat LeadSubmitted and an in-store Lead in every store", async () => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({ workspaceId: "1", event: "Lead" })

    expect(mocks.historyList.mock.calls[0]?.[0].event).toBe("lead")
    expect(mocks.inFlightMeta.mock.calls[0]?.[0].eventNames?.sort()).toEqual([
      "Lead",
      "LeadSubmitted",
    ])
  })

  test("a destination whose integration is gone reads history only", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.listByInboxIds.mockResolvedValue([])

    await listEvents({
      workspaceId: "1",
      destinationKey: "meta:messenger:5",
    })

    expect(mocks.historyList).toHaveBeenCalledTimes(1)
    expect(mocks.inFlightMeta).not.toHaveBeenCalled()
  })

  test("several destinations are read together by one lookup, and a single key joins them", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.listByInboxIds.mockResolvedValue([
      { channel: "messenger", integrationId: "9", inboxId: "5" },
      { channel: "whatsapp", integrationId: "11", inboxId: "6" },
    ])

    await listEvents({
      workspaceId: "1",
      destinationKey: "meta:messenger:5",
      destinationKeys: ["meta:whatsapp:6", "meta:messenger:5"],
    })

    expect(mocks.listByInboxIds).toHaveBeenCalledTimes(1)
    expect(mocks.historyList.mock.calls[0]?.[0].destinationKeys).toEqual([
      "meta:messenger:5",
      "meta:whatsapp:6",
    ])
    expect(mocks.inFlightMeta.mock.calls[0]?.[0].integrations).toEqual([
      { channel: "messenger", integrationId: "9" },
      { channel: "whatsapp", integrationId: "11" },
    ])
  })

  test("a Google destination among several keeps Google readable and Meta limited to its own keys", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.listByInboxIds.mockResolvedValue([
      { channel: "messenger", integrationId: "9", inboxId: "5" },
    ])

    await listEvents({
      workspaceId: "1",
      destinationKeys: ["meta:messenger:5", "googleAds:3"],
    })

    expect(mocks.historyList.mock.calls[0]?.[0].destinationKeys).toEqual([
      "meta:messenger:5",
    ])
    expect(mocks.googleList.mock.calls[0]?.[0].integrationGoogleAdsIds).toEqual(
      ["3"],
    )
  })

  test("the key a disconnected account's events carry filters them instead of being refused", async () => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({
      workspaceId: "1",
      destinationKeys: ["googleAds:disconnected"],
    })

    expect(mocks.googleList.mock.calls[0]?.[0].integrationGoogleAdsIds).toEqual(
      [null],
    )
  })

  test.each([
    [
      ["googleAds:3", "googleAds:disconnected"],
      ["3", null],
    ],
    [
      ["googleAds:disconnected", "googleAds:3"],
      [null, "3"],
    ],
  ])("several Google keys %j read every named account %j, not just the first", async (destinationKeys, accounts) => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({ workspaceId: "1", destinationKeys })

    const read = mocks.googleList.mock.calls[0]?.[0].integrationGoogleAdsIds
    expect(read).toHaveLength(accounts.length)
    expect(read).toEqual(expect.arrayContaining(accounts))
  })

  test("an import filter reads history and the Meta in-flight rows, and no Auto send or Google row", async () => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({ workspaceId: "1", importId: "77" })

    expect(mocks.historyList.mock.calls[0]?.[0].importId).toBe("77")
    expect(mocks.inFlightMeta.mock.calls[0]?.[0].importId).toBe("77")
    expect(mocks.inFlightAds).not.toHaveBeenCalled()
    expect(mocks.googleList).not.toHaveBeenCalled()
  })

  test("a rule filter reads history and the Auto send in-flight rows, and no Meta CAPI or Google row", async () => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({ workspaceId: "1", ruleId: "88" })

    expect(mocks.historyList.mock.calls[0]?.[0].ruleId).toBe("88")
    expect(mocks.inFlightAds.mock.calls[0]?.[0].ruleId).toBe("88")
    expect(mocks.inFlightMeta).not.toHaveBeenCalled()
    expect(mocks.googleList).not.toHaveBeenCalled()
  })

  test.each([
    ["not base64 json", "%%%"],
    [
      "valid json of another shape",
      Buffer.from('{"v":2}').toString("base64url"),
    ],
  ])("rejects an invalid cursor (%s)", async (_name, cursor) => {
    stores({ history: [], inFlight: [], google: [] })

    await expect(
      listEvents({ workspaceId: "1", cursor }),
    ).rejects.toMatchObject({ code: "invalidCursor" })
  })

  test("rejects a cursor reused with other filters, another range or another workspace", async () => {
    stores({
      history: [1, 2, 3].map((n) => ({
        id: `mc_${n}`,
        occurredAt: at(`2026-12-03T0${n}:00:00.000Z`),
      })),
      inFlight: [],
      google: [],
    })
    const { nextCursor } = await listEvents({
      workspaceId: "1",
      limit: 1,
    })

    for (const other of [
      { status: "failed" as const },
      { source: "flow" as const },
      { importId: "77" },
      { ruleId: "88" },
      { destinationKeys: ["meta:messenger:5"] },
      { from: at("2026-11-20T00:00:00.000Z") },
      { workspaceId: "2" },
    ]) {
      await expect(
        listEvents({
          workspaceId: "1",
          limit: 1,
          cursor: nextCursor ?? "",
          ...other,
        }),
      ).rejects.toMatchObject({ code: "cursorFilterMismatch" })
    }
  })

  test("a later page keeps the range of the first one when from/to are omitted", async () => {
    stores({
      history: [1, 2, 3].map((n) => ({
        id: `mc_${n}`,
        occurredAt: at(`2026-12-03T0${n}:00:00.000Z`),
      })),
      inFlight: [],
      google: [],
    })
    const first = await listEvents({
      workspaceId: "1",
      limit: 1,
    })
    vi.setSystemTime(at("2026-12-04T18:00:00.000Z"))

    await listEvents({
      workspaceId: "1",
      limit: 1,
      cursor: first.nextCursor ?? "",
    })

    const [firstCall, secondCall] = mocks.historyList.mock.calls
    expect(secondCall?.[0].since).toEqual(firstCall?.[0].since)
    expect(secondCall?.[0].until).toEqual(firstCall?.[0].until)
  })

  test.each([
    [
      "an end before the start",
      {
        from: at("2026-12-04T00:00:00.000Z"),
        to: at("2026-12-01T00:00:00.000Z"),
      },
    ],
  ])("rejects a range of %s", async (_name, range) => {
    await expect(
      listEvents({ workspaceId: "1", ...range }),
    ).rejects.toMatchObject({ code: "invalidRange" })
  })

  test("a start before the raw history is refused as rangeTooOld", async () => {
    await expect(
      listEvents({
        workspaceId: "1",
        from: at("2025-10-01T00:00:00.000Z"),
      }),
    ).rejects.toMatchObject({ code: "rangeTooOld" })
  })

  test("the last N days start at the workspace's local midnight, not the caller's clock", async () => {
    stores({ history: [], inFlight: [], google: [] })
    // 2026-12-04 12:00 UTC is already the 5th in Auckland (UTC+13), so the 7 days start on the 29th there.
    mocks.findWorkspace.mockResolvedValue({ timezone: "Pacific/Auckland" })

    await listEvents({ workspaceId: "1", rangeDays: 7 })

    expect(mocks.historyList.mock.calls[0]?.[0].since).toEqual(
      at("2026-11-28T11:00:00.000Z"),
    )
    expect(mocks.historyList.mock.calls[0]?.[0].until).toEqual(NOW)
  })

  test("an explicit from beats rangeDays, and a later page keeps the range of the first", async () => {
    stores({
      history: [1, 2, 3].map((n) => ({
        id: `mc_${n}`,
        occurredAt: at(`2026-12-03T0${n}:00:00.000Z`),
      })),
      inFlight: [],
      google: [],
    })
    mocks.findWorkspace.mockResolvedValue({ timezone: "UTC" })

    await listEvents({
      workspaceId: "1",
      rangeDays: 7,
      from: at("2026-12-01T00:00:00.000Z"),
    })
    expect(mocks.historyList.mock.calls[0]?.[0].since).toEqual(
      at("2026-12-01T00:00:00.000Z"),
    )

    const first = await listEvents({
      workspaceId: "1",
      rangeDays: 7,
      limit: 1,
    })
    mocks.findWorkspace.mockClear()
    await listEvents({
      workspaceId: "1",
      rangeDays: 7,
      limit: 1,
      cursor: first.nextCursor ?? "",
    })
    expect(mocks.findWorkspace).not.toHaveBeenCalled()
  })

  test("a workspace without a time zone counts its days in UTC", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.findWorkspace.mockResolvedValue(null)

    await listEvents({ workspaceId: "1", rangeDays: 1 })

    expect(mocks.historyList.mock.calls[0]?.[0].since).toEqual(
      at("2026-12-04T00:00:00.000Z"),
    )
  })

  test("the free-named events are every event that is not an internal one, in history and in flight, and never Google's", async () => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({ workspaceId: "1", event: "custom" })

    expect(mocks.historyList.mock.calls[0]?.[0].event).toBeUndefined()
    expect(mocks.historyList.mock.calls[0]?.[0].eventNotIn).toEqual(
      expect.arrayContaining(["purchase", "lead", "orderShipped"]),
    )
    expect(mocks.inFlightMeta.mock.calls[0]?.[0].eventNamesNotIn).toEqual(
      expect.arrayContaining(["Purchase", "LeadSubmitted", "Lead"]),
    )
    expect(mocks.inFlightMeta.mock.calls[0]?.[0].eventNames).toBeUndefined()
    expect(mocks.inFlightAds).not.toHaveBeenCalled()
    expect(mocks.googleList).not.toHaveBeenCalled()
  })

  test("a destination key of no known shape is reported, not guessed", async () => {
    await expect(
      listEvents({
        workspaceId: "1",
        destinationKey: "nope",
      }),
    ).rejects.toMatchObject({ code: "destinationNotFound" })
  })
})

describe("the source filter", () => {
  test("refuses api: no event carries it, and the daily stats cannot tell an API send from a member's", () => {
    const { source } = listConversionEventsInput.shape
    expect(source.safeParse("api").success).toBe(false)
    expect(source.safeParse("manual").success).toBe(true)
  })
})

describe("getEvent", () => {
  test("a Meta id reads the working row first, then history", async () => {
    mocks.metaFind.mockResolvedValue(null)
    mocks.findByOrigin.mockResolvedValue(
      historyRow({ id: "mc_7", occurredAt: NOW }, { status: "failed" }),
    )

    const event = await conversionsService.getEvent({
      workspaceId: "1",
      id: "mc_7",
    })

    expect(event).toMatchObject({ id: "mc_7", status: "failed" })
    expect(mocks.metaFind).toHaveBeenCalledWith({ id: "7", workspaceId: "1" })
    expect(mocks.findByOrigin).toHaveBeenCalledWith({
      workspaceId: "1",
      originStore: "metaCapi",
      originId: "7",
    })
  })

  test("the working row wins while it exists", async () => {
    mocks.metaFind.mockResolvedValue(
      metaWorking({ id: "mc_7", occurredAt: NOW }).event,
    )
    mocks.resolveLinks.mockResolvedValue({ inboxId: "5", contactId: null })

    const event = await conversionsService.getEvent({
      workspaceId: "1",
      id: "mc_7",
    })

    expect(event).toMatchObject({ id: "mc_7", status: "queued", isTest: false })
  })

  test("a working row keeps the test flag its history row recorded: only history knows the send carried a test code", async () => {
    const working = metaWorking({ id: "mc_7", occurredAt: NOW }).event
    mocks.metaFind.mockResolvedValue(working)
    mocks.resolveLinks.mockResolvedValue({ inboxId: "5", contactId: null })
    mocks.findByOrigin.mockResolvedValue(
      historyRow(
        { id: "mc_7", occurredAt: NOW },
        { status: "sent", isTest: true, attempts: working.attempt },
      ),
    )

    const event = await conversionsService.getEvent({
      workspaceId: "1",
      id: "mc_7",
    })

    expect(event).toMatchObject({ id: "mc_7", isTest: true })
  })

  test("a retry in flight is not the generation history recorded as a test", async () => {
    const working = metaWorking({ id: "mc_7", occurredAt: NOW }).event
    mocks.metaFind.mockResolvedValue({ ...working, attempt: 3 })
    mocks.resolveLinks.mockResolvedValue({ inboxId: "5", contactId: null })
    mocks.findByOrigin.mockResolvedValue(
      historyRow(
        { id: "mc_7", occurredAt: NOW },
        { status: "failed", isTest: true, attempts: 2 },
      ),
    )

    const event = await conversionsService.getEvent({
      workspaceId: "1",
      id: "mc_7",
    })

    expect(event).toMatchObject({ isTest: false })
  })

  test("an ac_ id reads the Auto send stores and a ga_ id Google only", async () => {
    mocks.adsFind.mockResolvedValue(null)
    mocks.findByOrigin.mockResolvedValue(null)
    await expect(
      conversionsService.getEvent({ workspaceId: "1", id: "ac_3" }),
    ).rejects.toMatchObject({ code: "eventNotFound" })
    expect(mocks.findByOrigin).toHaveBeenCalledWith(
      expect.objectContaining({ originStore: "adsConversion", originId: "3" }),
    )

    mocks.googleFind.mockResolvedValue(
      googleRow({ id: "ga_4", occurredAt: NOW }),
    )
    expect(
      await conversionsService.getEvent({ workspaceId: "1", id: "ga_4" }),
    ).toMatchObject({
      id: "ga_4",
      platform: "google",
      status: "sent",
    })
    expect(mocks.metaFind).not.toHaveBeenCalled()
  })

  test.each([
    "7",
    "mc_x",
    "zz_1",
    "",
  ])("rejects the malformed id %j", async (id) => {
    await expect(
      conversionsService.getEvent({ workspaceId: "1", id }),
    ).rejects.toMatchObject({ code: "invalidEventId" })
  })

  test.each([
    "mc_9223372036854775808",
    "ac_9223372036854775808",
    "ga_99999999999999999999",
  ])("rejects %j, past the bigint range, before reading any store", async (id) => {
    await expect(
      conversionsService.getEvent({ workspaceId: "1", id }),
    ).rejects.toMatchObject({ code: "invalidEventId" })
    expect(mocks.metaFind).not.toHaveBeenCalled()
    expect(mocks.adsFind).not.toHaveBeenCalled()
    expect(mocks.googleFind).not.toHaveBeenCalled()
  })

  test("the largest bigint id is read and is simply not found", async () => {
    mocks.metaFind.mockResolvedValue(null)
    mocks.findByOrigin.mockResolvedValue(null)

    await expect(
      conversionsService.getEvent({
        workspaceId: "1",
        id: "mc_9223372036854775807",
      }),
    ).rejects.toMatchObject({ code: "eventNotFound" })
    expect(mocks.metaFind).toHaveBeenCalledWith({
      id: "9223372036854775807",
      workspaceId: "1",
    })
  })
})

describe("event items describe themselves", () => {
  const row = { id: "mc_1", occurredAt: at("2026-12-03T10:00:00.000Z") }

  const listOne = async (overrides: object) => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.historyList.mockResolvedValue([historyRow(row, overrides)])
    const page = await listEvents({ workspaceId: "1" })
    return page.items[0]
  }

  test("names the destination, customer and origin from one batch of keyed reads", async () => {
    mocks.resolveLabels.mockResolvedValue({
      ...noLabels,
      destinations: { "messenger:5": "Shoe Shop" },
      contacts: { "7": "Lan Nguyen" },
      users: { "3": "Minh" },
    })

    const item = await listOne({
      contactId: "7",
      createdById: "3",
      source: "manual",
      rawSource: "manual",
      matchedAs: "chat",
    })

    expect(item).toMatchObject({
      destination: {
        key: "meta:messenger:5",
        kind: "messengerPage",
        name: "Shoe Shop",
      },
      customer: { contactId: "7", name: "Lan Nguyen", matchedAs: "chat" },
      sourceLabel: "Minh",
      event: "purchase",
      eventName: "Purchase",
    })
    expect(item).not.toHaveProperty("contactInboxId")
    expect(mocks.resolveLabels).toHaveBeenCalledTimes(1)
    expect(mocks.resolveLabels).toHaveBeenCalledWith({
      workspaceId: "1",
      inboxes: [{ channel: "messenger", inboxId: "5" }],
      contactIds: ["7"],
      contactInboxIds: [],
      ruleIds: [],
      flowIds: [],
      importIds: [],
      userIds: ["3"],
    })
  })

  test("reads the labels once for a whole page", async () => {
    stores({
      history: [
        { id: "mc_1", occurredAt: at("2026-12-03T10:00:00.000Z") },
        { id: "mc_2", occurredAt: at("2026-12-03T09:00:00.000Z") },
        { id: "mc_3", occurredAt: at("2026-12-03T08:00:00.000Z") },
      ],
      inFlight: [],
      google: [],
    })

    await listEvents({ workspaceId: "1" })

    expect(mocks.resolveLabels).toHaveBeenCalledTimes(1)
  })

  test("a free-named event is custom and keeps its name", async () => {
    const item = await listOne({
      event: "AddToCart",
      providerEventName: "AddToCart",
    })

    expect(item).toMatchObject({ event: "custom", eventName: "AddToCart" })
  })

  test.each([
    ["an import by its file", { importId: "4", source: "import" }, "sales.csv"],
    ["a flow by its name", { flowId: "8", source: "flow" }, "Welcome"],
    ["an API send without a member", { source: "manual" }, "API"],
    ["an in-store send", { source: "offline" }, "API"],
    ["an Auto send rule, which has no name", { source: "autoSend" }, null],
  ])("labels %s", async (_name, overrides, label) => {
    mocks.resolveLabels.mockResolvedValue({
      ...noLabels,
      imports: { "4": "sales.csv" },
      flows: { "8": "Welcome" },
    })

    expect((await listOne(overrides))?.sourceLabel).toBe(label)
  })

  test("a deleted customer or destination has no name instead of failing the page", async () => {
    const item = await listOne({ contactId: "7" })

    expect(item).toMatchObject({
      destination: { name: null },
      customer: { contactId: "7", name: null },
    })
  })

  test.each([
    [
      "a skipped event for a missing click",
      { status: "skipped", statusReason: "skipped_no_identity" },
      "noClickId",
    ],
    [
      "a disconnected destination",
      { status: "skipped", statusReason: "skipped_disconnected" },
      "notConnected",
    ],
    [
      "an expired event",
      { status: "failed", errorCode: "capi:expired" },
      "expired",
    ],
    [
      "an unknown outcome",
      { status: "failed", errorCode: "capi:outcomeUnknown" },
      "outcomeUnknown",
    ],
    [
      "a provider failure, whatever its raw text",
      {
        status: "failed",
        errorCode: "(#100) Invalid parameter for user 5551234",
      },
      "deliveryFailed",
    ],
  ])("maps %s to the failure code %s", async (_name, overrides, code) => {
    const item = await listOne(overrides)

    expect(item?.failure).toMatchObject({ code, message: expect.any(String) })
    expect(JSON.stringify(item)).not.toContain("5551234")
  })

  test("a sent event has no failure", async () => {
    expect((await listOne({}))?.failure).toBeNull()
  })
})

describe("event items of Auto send and Google Ads", () => {
  const row = { id: "mc_1", occurredAt: at("2026-12-03T10:00:00.000Z") }
  const trigger = { type: "orderStatus", statuses: ["orderShipped"] }

  test("an Auto send event carries its rule as data, with no English label", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.historyList.mockResolvedValue([
      historyRow(row, { source: "autoSend", rawSource: "rule", ruleId: "12" }),
    ])
    mocks.resolveLabels.mockResolvedValue({
      ...noLabels,
      rules: { "12": { eventType: "orderShipped", trigger } },
    })

    const [item] = (await listEvents({ workspaceId: "1" })).items

    expect(item).toMatchObject({
      sourceLabel: null,
      rule: { id: "12", eventType: "orderShipped", trigger },
    })
    expect(mocks.resolveLabels).toHaveBeenCalledWith(
      expect.objectContaining({ ruleIds: ["12"] }),
    )
  })

  test("a deleted rule leaves rule null", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.historyList.mockResolvedValue([
      historyRow(row, { source: "autoSend", rawSource: "rule", ruleId: "12" }),
    ])

    const [item] = (await listEvents({ workspaceId: "1" })).items

    expect(item?.rule).toBeNull()
  })

  test("a Google Ads conversion is a googleConversion named after its action, for the customer of its inbox", async () => {
    stores({
      history: [],
      inFlight: [],
      google: [{ id: "ga_4", occurredAt: row.occurredAt }],
    })
    mocks.googleList.mockResolvedValue([
      {
        ...googleRow({ id: "ga_4", occurredAt: row.occurredAt }),
        contactInboxId: "31",
        conversionActionId: "10",
        conversionActionName: "Shoe sale",
      },
    ])
    mocks.resolveLabels.mockResolvedValue({
      ...noLabels,
      contactInboxes: { "31": { contactId: "7", name: "Lan Nguyen" } },
    })

    const [item] = (await listEvents({ workspaceId: "1" })).items

    expect(item).toMatchObject({
      platform: "google",
      event: "googleConversion",
      eventName: "Shoe sale",
      destination: { kind: "googleAdsAccount" },
      customer: { contactId: "7", name: "Lan Nguyen", matchedAs: "chat" },
    })
    expect(mocks.resolveLabels).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxIds: ["31"] }),
    )
  })

  test("a Google conversion without an action name is named by its action id", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.googleList.mockResolvedValue([
      {
        ...googleRow({ id: "ga_4", occurredAt: row.occurredAt }),
        conversionActionName: null,
        conversionActionId: "10",
      },
    ])

    const [item] = (await listEvents({ workspaceId: "1" })).items

    expect(item?.eventName).toBe("10")
  })

  test.each([
    ["messenger", "messengerPage"],
    ["instagram", "instagramAccount"],
    ["whatsapp", "whatsappNumber"],
  ])("a %s destination is a %s", async (channel, kind) => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.historyList.mockResolvedValue([
      historyRow(row, { channel, destinationKey: `meta:${channel}:5` }),
    ])

    const [item] = (await listEvents({ workspaceId: "1" })).items

    expect(item?.destination.kind).toBe(kind)
  })

  test("an in-store event for an existing contact names that customer", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.historyList.mockResolvedValue([
      historyRow(row, { contactId: "7", matchedAs: "inStore" }),
    ])
    mocks.resolveLabels.mockResolvedValue({
      ...noLabels,
      contacts: { "7": "Lan Nguyen" },
    })

    const [item] = (await listEvents({ workspaceId: "1" })).items

    expect(item?.customer).toEqual({
      contactId: "7",
      name: "Lan Nguyen",
      matchedAs: "inStore",
    })
  })
})

describe("listEvents search", () => {
  const scope = { contactIds: ["7"], orderIds: [] as string[] }

  beforeEach(() => {
    mocks.findIdsByKeyword.mockResolvedValue(["7"])
    mocks.findIdByNumber.mockResolvedValue(null)
  })

  test("reads every store by the customers it resolved, through the contacts list's own keyword search", async () => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({ workspaceId: "1", search: "lan" })

    expect(mocks.findIdsByKeyword).toHaveBeenCalledWith({
      workspaceId: "1",
      keyword: "lan",
      includeEmailAndPhone: true,
      limit: 201,
    })
    expect(mocks.findIdByNumber).not.toHaveBeenCalled()
    expect(mocks.historyList.mock.calls[0]?.[0].search).toEqual(scope)
    expect(mocks.inFlightMeta.mock.calls[0]?.[0].search).toEqual(scope)
    expect(mocks.googleList.mock.calls[0]?.[0].contactIds).toEqual(["7"])
  })

  test("a caller without email and phone access searches names only", async () => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({
      workspaceId: "1",
      search: "lan",
      includeEmailAndPhone: false,
    })

    expect(mocks.findIdsByKeyword).toHaveBeenCalledWith(
      expect.objectContaining({ includeEmailAndPhone: false }),
    )
  })

  test("an order number finds the order's events as well as a customer's", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.findIdByNumber.mockResolvedValue("99")

    await listEvents({ workspaceId: "1", search: "1042" })

    expect(mocks.findIdByNumber).toHaveBeenCalledWith({
      workspaceId: "1",
      number: 1042,
    })
    expect(mocks.historyList.mock.calls[0]?.[0].search).toEqual({
      contactIds: ["7"],
      orderIds: ["99"],
    })
    expect(mocks.inFlightMeta.mock.calls[0]?.[0].search).toEqual({
      contactIds: ["7"],
      orderIds: ["99"],
    })
  })

  test("a term that matches nobody reads no store", async () => {
    mocks.findIdsByKeyword.mockResolvedValue([])

    await expect(
      listEvents({ workspaceId: "1", search: "nobody" }),
    ).resolves.toEqual({ items: [], nextCursor: null })
    expect(mocks.historyList).not.toHaveBeenCalled()
  })

  test("a term that names too many customers is refused, not read partially", async () => {
    mocks.findIdsByKeyword.mockResolvedValue(
      Array.from({ length: 201 }, (_, index) => String(index)),
    )

    await expect(
      listEvents({ workspaceId: "1", search: "ann" }),
    ).rejects.toMatchObject({ code: "searchTooBroad", httpStatusCode: 422 })
    expect(mocks.historyList).not.toHaveBeenCalled()
  })

  test("a short word is refused but a short order number is not, and it reads no contacts", async () => {
    await expect(
      listEvents({ workspaceId: "1", search: "an" }),
    ).rejects.toMatchObject({ code: "searchTooShort" })

    stores({ history: [], inFlight: [], google: [] })
    mocks.findIdByNumber.mockResolvedValue("99")
    await expect(
      listEvents({ workspaceId: "1", search: "12" }),
    ).resolves.toMatchObject({ items: [] })
    expect(mocks.findIdsByKeyword).not.toHaveBeenCalled()
  })

  test("a cursor is only valid for the search it was issued for", async () => {
    stores({
      history: [
        { id: "mc_1", occurredAt: at("2026-12-03T10:00:00.000Z") },
        { id: "mc_2", occurredAt: at("2026-12-03T09:00:00.000Z") },
      ],
      inFlight: [],
      google: [],
    })
    const first = await listEvents({
      workspaceId: "1",
      search: "lan",
      limit: 1,
    })

    await expect(
      listEvents({
        workspaceId: "1",
        search: "minh",
        limit: 1,
        cursor: first.nextCursor ?? "",
      }),
    ).rejects.toMatchObject({ code: "cursorFilterMismatch" })
  })
})

/** A `TiktokConversionEvent` row; `tt_<id>` is its public id. */
const tiktokRow = (row: Row, overrides: object = {}) => ({
  id: row.id.replace("tt_", ""),
  workspaceId: "1",
  orderId: "77",
  contactId: "12",
  eventId: "order-purchase-77",
  eventName: "Purchase",
  value: 150_000,
  currency: "VND",
  pixelCode: "PIXEL1",
  payload: {},
  status: "sent",
  error: null,
  attempts: 1,
  sentAt: row.occurredAt,
  createdAt: row.occurredAt,
  updatedAt: row.occurredAt,
  ...overrides,
})

describe("TikTok events", () => {
  test("are merged into the list in the shared (occurredAt, id) order", async () => {
    const same = at("2026-12-03T10:00:00.000Z")
    stores({
      history: [{ id: "mc_9", occurredAt: same }],
      inFlight: [],
      google: [{ id: "ga_4", occurredAt: same }],
    })
    mocks.tiktokList.mockResolvedValue([
      tiktokRow({ id: "tt_5", occurredAt: same }),
      tiktokRow({ id: "tt_6", occurredAt: at("2026-12-03T12:00:00.000Z") }),
    ])

    const page = await listEvents({ workspaceId: "1" })

    expect(ids(page.items)).toEqual(["tt_6", "tt_5", "mc_9", "ga_4"])
  })

  test("platform tiktok reads TikTok only; another platform skips it", async () => {
    stores({ history: [], inFlight: [], google: [] })

    await listEvents({ workspaceId: "1", platform: "tiktok" })
    expect(mocks.tiktokList).toHaveBeenCalledTimes(1)
    expect(mocks.historyList).not.toHaveBeenCalled()
    expect(mocks.inFlightMeta).not.toHaveBeenCalled()
    expect(mocks.googleList).not.toHaveBeenCalled()

    await listEvents({ workspaceId: "1", platform: "meta" })
    await listEvents({ workspaceId: "1", platform: "google" })
    expect(mocks.tiktokList).toHaveBeenCalledTimes(1)
  })

  test.each([
    { event: "purchase" },
    { event: "custom" },
    { destinationKey: "meta:messenger:5" },
    { ruleId: "3" },
    { importId: "4" },
    { status: "processing" as const },
    { source: "autoSend" as const },
  ])("a filter TikTok events cannot match (%j) leaves them out", async (filter) => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.listByInboxIds.mockResolvedValue([])

    await listEvents({ workspaceId: "1", ...filter })

    expect(mocks.tiktokList).not.toHaveBeenCalled()
  })

  test("status, origin and search reach the TikTok query as its own values", async () => {
    stores({ history: [], inFlight: [], google: [] })
    mocks.findIdsByKeyword.mockResolvedValue(["12"])
    mocks.findIdByNumber.mockResolvedValue(null)

    await listEvents({
      workspaceId: "1",
      status: "failed",
      source: "flow",
      search: "Lan",
    })

    expect(mocks.tiktokList).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        statuses: ["failed"],
        origins: ["flowStep"],
        search: { contactIds: ["12"], orderIds: [] },
      }),
    )
  })

  test("a tt_ id reads TikTok only and describes itself without TikTok's raw error", async () => {
    mocks.tiktokFind.mockResolvedValue(
      tiktokRow(
        { id: "tt_5", occurredAt: NOW },
        { status: "failed", error: "40001: token for 0912345678 refused" },
      ),
    )

    const event = await conversionsService.getEvent({
      workspaceId: "1",
      id: "tt_5",
    })

    expect(mocks.tiktokFind).toHaveBeenCalledWith({
      id: "5",
      workspaceId: "1",
    })
    expect(mocks.metaFind).not.toHaveBeenCalled()
    expect(mocks.googleFind).not.toHaveBeenCalled()
    expect(event).toMatchObject({
      id: "tt_5",
      platform: "tiktok",
      channel: "tiktok",
      event: "tiktokEvent",
      eventName: "Purchase",
      destination: {
        key: "tiktok:PIXEL1",
        kind: "tiktokPixel",
        name: "PIXEL1",
      },
      source: "manual",
      rawSource: "order",
      status: "failed",
      failure: { code: "deliveryFailed" },
      value: "150000",
      currency: "VND",
      orderId: "77",
      customer: { contactId: "12" },
    })
    expect(JSON.stringify(event)).not.toContain("0912345678")
  })

  test("a flow step event is a flow event, and a skipped one reads as not connected", async () => {
    mocks.tiktokFind.mockResolvedValue(
      tiktokRow(
        { id: "tt_8", occurredAt: NOW },
        {
          eventId: "contact-event-abc",
          orderId: null,
          status: "skipped",
          error: "notConnected",
        },
      ),
    )

    expect(
      await conversionsService.getEvent({ workspaceId: "1", id: "tt_8" }),
    ).toMatchObject({
      source: "flow",
      rawSource: "flowStep",
      status: "skipped",
      failure: { code: "notConnected" },
    })
  })
})
