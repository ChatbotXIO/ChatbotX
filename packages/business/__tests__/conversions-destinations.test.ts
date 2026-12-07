import type { ConversionDestinationRow } from "@chatbotx.io/database/repositories"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  workspaceFindById: vi.fn(),
  listInventory: vi.fn(),
  listByKeys: vi.fn(),
  countByClassification: vi.fn(),
  sumByDestination: vi.fn(),
  googleSetup: vi.fn(),
  credential: vi.fn(),
  ownerId: vi.fn(),
  userFindById: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  conversionDestinationRepository: {
    listInventory: mocks.listInventory,
    listByKeys: mocks.listByKeys,
    countByClassification: mocks.countByClassification,
  },
  conversionStatRepository: { sumByDestination: mocks.sumByDestination },
}))
vi.mock("../src/user/service", () => ({
  userService: { findById: mocks.userFindById },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: vi.fn(), findById: mocks.workspaceFindById },
}))
vi.mock("../src/google-ads/stats", () => ({ getGoogleAdsDayCounts: vi.fn() }))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: {
    getSetup: mocks.googleSetup,
  },
}))
vi.mock("../src/platform-credential/service", () => ({
  platformCredentialService: { resolveForOwner: mocks.credential },
}))
vi.mock("../src/google-ads/owner", () => ({
  resolveCredentialOwnerIdForWorkspace: mocks.ownerId,
}))

const { conversionsService } = await import("../src/conversions/service")
const { loadDestinationSetupInputs } = await import(
  "../src/conversions/setup-state"
)

const row = (
  index: number,
  overrides: Partial<ConversionDestinationRow> = {},
): ConversionDestinationRow => ({
  channel: "messenger",
  integrationId: `i${index}`,
  inboxId: `${index}`,
  destinationKey: `meta:messenger:${String(index).padStart(4, "0")}`,
  name: `Page ${index}`,
  subtitle: null,
  supported: true,
  platformUnconfigured: false,
  capiScopeCheckedAt: null,
  datasetId: "ds",
  capiDisconnectedAt: null,
  hasCapiAccessToken: false,
  hasCapiScope: true,
  capiTestEventCode: null,
  capiLastTestedAt: null,
  capiLastTestSucceededAt: null,
  capiLastTestFailureCode: null,
  capiLastConnectFailedAt: null,
  capiLastConnectFailureCode: null,
  capiSettingsUpdatedAt: null,
  capiConnectionMethod: null,
  capiSettingsUpdatedById: null,
  adCustomers7d: 0,
  adCustomers30d: 0,
  enabledRules: 1,
  totalRules: 1,
  attempts24h: 0,
  failures24h: 0,
  lastSentAt: null,
  hasMetaCapiEvent: false,
  connection: "connected",
  classification: "waiting",
  classRank: 4,
  ...overrides,
})

const googleConnected = (
  readiness: string,
  overrides: { setupError?: string; acceptedCustomerDataTerms?: boolean } = {},
) =>
  mocks.googleSetup.mockResolvedValue({
    readiness,
    integration: {
      id: "3",
      customerId: "123-456",
      descriptiveName: "Google Shop",
      currencyCode: "USD",
      auth: {},
      acceptedCustomerDataTerms: overrides.acceptedCustomerDataTerms ?? null,
      setupError: overrides.setupError ?? null,
      conversionActions: [],
      conversionActionsSyncedAt: null,
    },
  })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.workspaceFindById.mockResolvedValue({ timezone: "UTC" })
  mocks.listInventory.mockResolvedValue([])
  mocks.listByKeys.mockResolvedValue([])
  mocks.sumByDestination.mockResolvedValue([])
  mocks.googleSetup.mockResolvedValue(null)
  mocks.credential.mockResolvedValue({ config: { capiConfigId: "cfg" } })
  mocks.ownerId.mockResolvedValue("1")
})

describe("listDestinations query plan", () => {
  test.each([
    0, 20, 200,
  ])("reads a fixed number of times for %i destinations", async (count) => {
    mocks.listInventory.mockImplementation(async ({ limit }) =>
      Array.from({ length: Math.min(count, limit) }, (_, index) => row(index)),
    )
    mocks.sumByDestination.mockImplementation(async ({ destinationKeys }) =>
      destinationKeys.map((destinationKey: string) => ({
        destinationKey,
        status: "sent",
        count: 2,
      })),
    )

    const page = await conversionsService.listDestinations({
      workspaceId: "1",
      limit: 50,
    })

    expect(page.items).toHaveLength(Math.min(count, 50))
    expect(mocks.listInventory).toHaveBeenCalledTimes(1)
    expect(mocks.sumByDestination).toHaveBeenCalledTimes(1)
    expect(mocks.credential).toHaveBeenCalledTimes(1)
    expect(mocks.googleSetup).toHaveBeenCalledTimes(1)
    expect(mocks.listByKeys).not.toHaveBeenCalled()
  })

  test("loading the setup inputs of many destinations is one repository read", async () => {
    await loadDestinationSetupInputs({
      workspaceId: "1",
      destinationKeys: Array.from(
        { length: 200 },
        (_, index) => `meta:messenger:${index + 1}`,
      ),
    })

    expect(mocks.listByKeys).toHaveBeenCalledTimes(1)
    expect(mocks.credential).toHaveBeenCalledTimes(1)
    expect(mocks.listByKeys.mock.calls[0]?.[0].keys).toHaveLength(200)
  })

  test("a Google key or a malformed key names no Meta destination", async () => {
    await loadDestinationSetupInputs({
      workspaceId: "1",
      destinationKeys: ["googleAds:3", "bogus", "meta:messenger:integration:4"],
    })

    expect(mocks.listByKeys.mock.calls[0]?.[0].keys).toEqual([])
  })
})

describe("listDestinations items", () => {
  test("returns the key, the integration id and channel, the setup state and lifetime counts", async () => {
    mocks.listInventory.mockResolvedValue([
      row(1, {
        adCustomers30d: 4,
        lastSentAt: new Date("2026-12-01T00:00:00.000Z"),
      }),
    ])
    mocks.sumByDestination.mockResolvedValue([
      { destinationKey: "meta:messenger:0001", status: "sent", count: 90 },
      { destinationKey: "meta:messenger:0001", status: "failed", count: 4 },
      { destinationKey: "meta:messenger:0001", status: "skipped", count: 50 },
    ])

    const { items } = await conversionsService.listDestinations({
      workspaceId: "1",
    })

    expect(items[0]).toMatchObject({
      destinationKey: "meta:messenger:0001",
      platform: "meta",
      channel: "messenger",
      integrationId: "i1",
      adCustomers30d: 4,
      lifetime: { sent: 90, failed: 4 },
      autoSendRules: { enabled: 1, total: 1 },
    })
    expect(items[0]?.setup.steps).toHaveLength(5)
  })

  test("a destination with no stats yet has zero lifetime counts", async () => {
    mocks.listInventory.mockResolvedValue([row(1)])

    expect(
      (await conversionsService.listDestinations({ workspaceId: "1" })).items[0]
        ?.lifetime,
    ).toEqual({
      sent: 0,
      failed: 0,
    })
  })

  test("filters, sort and the whatsapp setting reach the inventory query", async () => {
    mocks.credential.mockResolvedValue(undefined)

    await conversionsService.listDestinations({
      workspaceId: "1",
      classification: "needsAttention",
      channel: "whatsapp",
      hasAdCustomers: true,
      connected: true,
      search: "shop",
      sort: "adCustomers",
      limit: 10,
    })

    expect(mocks.listInventory.mock.calls[0]?.[0]).toMatchObject({
      classification: "needsAttention",
      channel: "whatsapp",
      hasAdCustomers: true,
      connected: true,
      search: "shop",
      sort: "adCustomers",
      limit: 11,
      whatsappConfigured: false,
      highFailureMinAttempts: 20,
      highFailureRatio: 0.2,
    })
  })
})

describe("listDestinations paging", () => {
  const inventory = (rows: ConversionDestinationRow[]) =>
    mocks.listInventory.mockImplementation(async ({ limit }) =>
      rows.slice(0, limit),
    )

  test("a next cursor carries the last position, and the next read starts after it", async () => {
    const rows = [1, 2, 3].map((index) =>
      row(index, { adCustomers30d: 10 - index, classRank: 4 }),
    )
    inventory(rows)

    const first = await conversionsService.listDestinations({
      workspaceId: "1",
      limit: 2,
    })
    expect(first.items).toHaveLength(2)
    expect(first.nextCursor).not.toBeNull()

    await conversionsService.listDestinations({
      workspaceId: "1",
      limit: 2,
      cursor: first.nextCursor ?? "",
    })
    expect(mocks.listInventory.mock.calls[1]?.[0].after).toEqual({
      classRank: 4,
      adCustomers30d: 8,
      failures24h: 0,
      destinationKey: "meta:messenger:0002",
    })
  })

  test("the last page has no cursor", async () => {
    inventory([row(1)])

    expect(
      (
        await conversionsService.listDestinations({
          workspaceId: "1",
          limit: 2,
        })
      ).nextCursor,
    ).toBeNull()
  })

  test("a cursor of another sort or filter, or a damaged one, is rejected", async () => {
    inventory([1, 2, 3].map((index) => row(index)))
    const { nextCursor } = await conversionsService.listDestinations({
      workspaceId: "1",
      limit: 1,
    })

    await expect(
      conversionsService.listDestinations({
        workspaceId: "1",
        limit: 1,
        sort: "adCustomers",
        cursor: nextCursor ?? "",
      }),
    ).rejects.toMatchObject({ code: "cursorFilterMismatch" })
    await expect(
      conversionsService.listDestinations({
        workspaceId: "1",
        limit: 1,
        search: "x",
        cursor: nextCursor ?? "",
      }),
    ).rejects.toMatchObject({ code: "cursorFilterMismatch" })
    await expect(
      conversionsService.listDestinations({
        workspaceId: "1",
        limit: 1,
        connected: true,
        cursor: nextCursor ?? "",
      }),
    ).rejects.toMatchObject({ code: "cursorFilterMismatch" })
    await expect(
      conversionsService.listDestinations({
        workspaceId: "1",
        cursor: "garbage",
      }),
    ).rejects.toMatchObject({ code: "invalidCursor" })
  })
})

describe("Google Ads in the destination list", () => {
  test("a ready Google account sorts among the ready destinations and shows no lifetime counts", async () => {
    googleConnected("ready")
    mocks.listInventory.mockResolvedValue([
      row(1, {
        classification: "needsAttention",
        classRank: 0,
        lastSentAt: new Date(),
      }),
      row(2, { classification: "ready", classRank: 2, lastSentAt: new Date() }),
      row(3, { classification: "notConnected", classRank: 4 }),
    ])

    const { items } = await conversionsService.listDestinations({
      workspaceId: "1",
    })

    expect(items.map((item) => item.platform)).toEqual([
      "meta",
      "google",
      "meta",
      "meta",
    ])
    const google = items.find((item) => item.platform === "google")
    expect(google).toMatchObject({
      destinationKey: "googleAds:3",
      channel: null,
      integrationId: "3",
      name: "Google Shop",
      lifetime: null,
      setup: { classification: "ready" },
    })
  })

  test.each([
    ["needs_reauth", "needsAttention"],
    ["setup_incomplete", "setupNotFinished"],
    ["ready", "ready"],
  ])("Google readiness %s is %s", async (readiness, classification) => {
    googleConnected(readiness)

    const { items } = await conversionsService.listDestinations({
      workspaceId: "1",
      platform: "google",
    })

    expect(items[0]?.setup.classification).toBe(classification)
    expect(mocks.listInventory).not.toHaveBeenCalled()
  })

  test("it appears once, on the page where its position falls", async () => {
    googleConnected("ready")
    const rows = [1, 2, 3, 4].map((index) =>
      row(index, {
        classification: "ready",
        classRank: 2,
        adCustomers30d: 0,
        lastSentAt: new Date(),
      }),
    )
    mocks.listInventory.mockImplementation(async ({ limit, after }) =>
      rows
        .filter(
          (entry) => !after || entry.destinationKey > after.destinationKey,
        )
        .slice(0, limit),
    )

    const seen: string[] = []
    let cursor: string | undefined
    for (let guard = 0; guard < 6; guard++) {
      const page = await conversionsService.listDestinations({
        workspaceId: "1",
        limit: 2,
        cursor,
      })
      seen.push(...page.items.map((item) => item.destinationKey))
      if (!page.nextCursor) {
        break
      }
      cursor = page.nextCursor
    }

    // Same class and no ad customers: ordered by key, and `g` sorts before `m`.
    expect(seen).toEqual([
      "googleAds:3",
      "meta:messenger:0001",
      "meta:messenger:0002",
      "meta:messenger:0003",
      "meta:messenger:0004",
    ])
  })

  test("Google's setup is read once and listed step by step from the stored readiness", async () => {
    googleConnected("needs_reauth")

    const { items } = await conversionsService.listDestinations({
      workspaceId: "1",
      platform: "google",
    })

    expect(mocks.googleSetup).toHaveBeenCalledTimes(1)
    expect(items[0]?.setup).toEqual({
      classification: "needsAttention",
      stage: "connect",
      steps: [
        { key: "connect", status: "actionNeeded", reasonCode: "needsReauth" },
        { key: "conversionAccount", status: "done", reasonCode: null },
        { key: "customerDataTerms", status: "done", reasonCode: null },
      ],
    })
  })

  test.each([
    [
      "setup_incomplete",
      {},
      "conversionAccount",
      "setupIncomplete",
      "setupNotFinished",
    ],
    [
      "ready",
      { setupError: "sync_failed" },
      "conversionAccount",
      "sync_failed",
      "needsAttention",
    ],
    [
      "ready",
      { acceptedCustomerDataTerms: false },
      "customerDataTerms",
      "customer_data_terms_not_accepted",
      "needsAttention",
    ],
    ["ready", {}, null, null, "ready"],
  ])("Google %s %j", async (readiness, overrides, stage, reason, classification) => {
    googleConnected(readiness, overrides)

    const { setup: state } = await conversionsService.getDestination({
      workspaceId: "1",
      destinationKey: "googleAds:3",
    })

    expect(state).toMatchObject({ classification, stage })
    expect(
      state.steps.find((entry) => entry.reasonCode)?.reasonCode ?? null,
    ).toBe(reason)
  })

  test("a Google key of another account, or none connected, has no setup state", async () => {
    googleConnected("ready")
    await expect(
      conversionsService.getDestination({
        workspaceId: "1",
        destinationKey: "googleAds:9",
      }),
    ).rejects.toMatchObject({ code: "destinationNotFound" })
    mocks.googleSetup.mockResolvedValue(null)
    await expect(
      conversionsService.getDestination({
        workspaceId: "1",
        destinationKey: "googleAds:3",
      }),
    ).rejects.toMatchObject({ code: "destinationNotFound" })
  })

  test("filters that cannot match Google leave it out", async () => {
    googleConnected("ready")

    for (const filters of [
      { platform: "meta" as const },
      { channel: "messenger" as const },
      { hasAdCustomers: true },
      { connected: true as const },
      { classification: "needsAttention" as const },
      { search: "nothing" },
    ]) {
      const { items } = await conversionsService.listDestinations({
        workspaceId: "1",
        ...filters,
      })
      expect(items.some((item) => item.platform === "google")).toBe(false)
    }
  })
})

describe("destination counts by classification", () => {
  test("add Google's classification to the Meta counts", async () => {
    googleConnected("setup_incomplete")
    mocks.countByClassification.mockResolvedValue([
      { classification: "ready", count: 2, connected: 2 },
      { classification: "needsAttention", count: 1, connected: 0 },
    ])

    const counts =
      await conversionsService.countDestinationsByClassification("1")

    expect(counts.byClassification).toEqual({
      ready: 2,
      needsAttention: 1,
      setupNotFinished: 1,
      waiting: 0,
      notConnected: 0,
      unavailable: 0,
    })
    // The failed first connect is not connected; Google Ads is.
    expect(counts.connected).toBe(3)
  })
})

describe("getIntegrationDestination", () => {
  test("reads the destination keyed by the integration's inbox", async () => {
    mocks.listByKeys.mockResolvedValue([row(7)])

    const item = await conversionsService.getIntegrationDestination({
      workspaceId: "1",
      channel: "messenger",
      inboxId: "0007",
      integrationId: "i7",
    })

    expect(item?.destinationKey).toBe("meta:messenger:0007")
  })

  test("is null when the integration has no destination; other failures are not swallowed", async () => {
    mocks.listByKeys.mockResolvedValue([])
    await expect(
      conversionsService.getIntegrationDestination({
        workspaceId: "1",
        channel: "messenger",
        inboxId: "9",
        integrationId: "i9",
      }),
    ).resolves.toBeNull()

    mocks.listByKeys.mockRejectedValue(new Error("db down"))
    await expect(
      conversionsService.getIntegrationDestination({
        workspaceId: "1",
        channel: "messenger",
        inboxId: "9",
        integrationId: "i9",
      }),
    ).rejects.toThrow("db down")
  })
})

describe("getDestination", () => {
  test("returns the same item a list page returns, with its lifetime counts", async () => {
    mocks.listByKeys.mockResolvedValue([row(7)])
    mocks.sumByDestination.mockResolvedValue([
      { destinationKey: "meta:messenger:0007", status: "sent", count: 5 },
      { destinationKey: "meta:messenger:0007", status: "failed", count: 1 },
    ])

    const item = await conversionsService.getDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:0007",
    })

    expect(item).toMatchObject({
      destinationKey: "meta:messenger:0007",
      platform: "meta",
      integrationId: "i7",
      lifetime: { sent: 5, failed: 1 },
    })
  })

  test("a single read carries the settings facts; a list page carries none", async () => {
    const updatedAt = new Date("2026-11-30T10:00:00Z")
    mocks.userFindById.mockResolvedValue({ name: "Mai" })
    mocks.listByKeys.mockResolvedValue([
      row(7, {
        hasCapiAccessToken: true,
        capiSettingsUpdatedAt: updatedAt,
        capiSettingsUpdatedById: "42",
        capiTestEventCode: "TEST1",
      }),
    ])
    const item = await conversionsService.getDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:0007",
    })
    expect(item.details).toEqual({
      datasetId: "ds",
      connectionMethod: "dedicatedToken",
      settingsUpdatedAt: updatedAt,
      lastEditor: { kind: "member", name: "Mai" },
      testModeOn: true,
    })
    expect(item.details).not.toHaveProperty("testEventCode")
    expect(mocks.userFindById).toHaveBeenCalledWith("42")

    mocks.listInventory.mockResolvedValue([row(7)])
    const page = await conversionsService.listDestinations({ workspaceId: "1" })
    expect(page.items[0]?.details).toBeNull()
  })

  test("the Page-wide test code is returned only when the caller asks for it", async () => {
    mocks.listByKeys.mockResolvedValue([row(7, { capiTestEventCode: "TEST1" })])
    const asked = await conversionsService.getDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:0007",
      includeTestEventCode: true,
    })
    const notAsked = await conversionsService.getDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:0007",
    })
    const viaIntegration = await conversionsService.getIntegrationDestination({
      workspaceId: "1",
      channel: "messenger",
      inboxId: "i7",
      integrationId: "i7",
    })

    expect(asked.details).toMatchObject({
      testModeOn: true,
      testEventCode: "TEST1",
    })
    expect(notAsked.details).toMatchObject({ testModeOn: true })
    expect(notAsked.details).not.toHaveProperty("testEventCode")
    expect(viaIntegration?.details).not.toHaveProperty("testEventCode")
  })

  test("the stored test code is null when test mode is off", async () => {
    mocks.listByKeys.mockResolvedValue([row(7, { capiTestEventCode: "" })])
    const item = await conversionsService.getDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:0007",
      includeTestEventCode: true,
    })
    expect(item.details).toMatchObject({
      testModeOn: false,
      testEventCode: null,
    })
  })

  test("the stored connection method wins; a legacy row keeps the derived wording; a disconnected one has none", async () => {
    const readMethod = async (overrides: Partial<ReturnType<typeof row>>) => {
      mocks.listByKeys.mockResolvedValue([row(7, overrides)])
      const item = await conversionsService.getDestination({
        workspaceId: "1",
        destinationKey: "meta:messenger:0007",
      })
      return item.details?.connectionMethod
    }

    await expect(
      readMethod({
        hasCapiAccessToken: true,
        capiConnectionMethod: "facebookLogin",
      }),
    ).resolves.toBe("facebookLogin")
    await expect(
      readMethod({
        hasCapiAccessToken: true,
        capiConnectionMethod: "customDataset",
      }),
    ).resolves.toBe("customDataset")
    await expect(
      readMethod({ hasCapiAccessToken: true, capiConnectionMethod: null }),
    ).resolves.toBe("dedicatedToken")
    await expect(
      readMethod({ hasCapiAccessToken: false, capiConnectionMethod: null }),
    ).resolves.toBe("channelLogin")
    await expect(
      readMethod({
        connection: "notConnected",
        capiConnectionMethod: "facebookLogin",
      }),
    ).resolves.toBeNull()
  })

  test("a change made with an API token reads as the API, an unchanged row as nobody, a disconnected one has no method", async () => {
    const updatedAt = new Date("2026-11-30T10:00:00Z")
    mocks.listByKeys.mockResolvedValue([
      row(7, {
        capiSettingsUpdatedAt: updatedAt,
        capiSettingsUpdatedById: null,
      }),
    ])
    const viaApi = await conversionsService.getDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:0007",
    })
    expect(viaApi.details).toMatchObject({
      lastEditor: { kind: "api" },
      connectionMethod: "channelLogin",
    })
    expect(mocks.userFindById).not.toHaveBeenCalled()

    mocks.listByKeys.mockResolvedValue([row(7, { connection: "notConnected" })])
    const untouched = await conversionsService.getDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:0007",
    })
    expect(untouched.details).toMatchObject({
      lastEditor: null,
      connectionMethod: null,
      settingsUpdatedAt: null,
    })
  })

  test("a key that names no live destination is destinationNotFound", async () => {
    await expect(
      conversionsService.getDestination({
        workspaceId: "1",
        destinationKey: "meta:messenger:9",
      }),
    ).rejects.toMatchObject({ code: "destinationNotFound" })
    await expect(
      conversionsService.getDestination({
        workspaceId: "1",
        destinationKey: "meta:messenger:integration:4",
      }),
    ).rejects.toMatchObject({ code: "destinationNotFound" })
    expect(mocks.listByKeys).toHaveBeenCalledTimes(2)
  })

  test("the Google Ads destination is found by its key only", async () => {
    googleConnected("ready")

    await expect(
      conversionsService.getDestination({
        workspaceId: "1",
        destinationKey: "googleAds:3",
      }),
    ).resolves.toMatchObject({ platform: "google", lifetime: null })
    await expect(
      conversionsService.getDestination({
        workspaceId: "1",
        destinationKey: "googleAds:99",
      }),
    ).rejects.toMatchObject({ code: "destinationNotFound" })
  })
})
