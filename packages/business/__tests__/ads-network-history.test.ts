import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  account,
  mocks,
  outcome,
  resetAdsReportMocks,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// ads.listNetworkChanges on its production path. The networks' answers (Meta's
// activities reader, Google's `getChangeEvents` action), the connections and
// Google's daily quota are faked, shaped from the official docs (docs only,
// not checked on a real account); Redis (admission, Meta points) runs on the
// shared in-memory fake. The exact requests are tested in the integrations'
// own tests.
// ---------------------------------------------------------------------------

const fakes = vi.hoisted(() => ({
  activities: vi.fn(),
  ownChanges: vi.fn(),
  listAccounts: vi.fn(),
  getSetup: vi.fn(),
  resolveDeveloperToken: vi.fn(),
  buildActionContext: vi.fn(),
  runAction: vi.fn(),
  charge: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))
vi.mock("../src/swr-cache", async () => ({
  ...(await import("./helpers/ads-report-harness")).swrModule,
}))
vi.mock("../src/ads-analytics/reporting-sources", async () => ({
  ...(await import("./helpers/ads-report-harness")).reportingSourcesModule,
}))
vi.mock("@chatbotx.io/database/repositories/ads-change", () => ({
  adsChangeRepository: { listChanges: fakes.ownChanges },
}))
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  advertisingInventoryRepository: { listAccounts: fakes.listAccounts },
  workspaceRepository: { listTimezones: vi.fn().mockResolvedValue([]) },
}))
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-facebook-ads")
  >()),
  getAccountActivities: fakes.activities,
}))
vi.mock("@chatbotx.io/integration-google-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-google-ads")
  >()),
  integration: { runAction: fakes.runAction },
}))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: {
    getSetup: fakes.getSetup,
    resolveDeveloperToken: fakes.resolveDeveloperToken,
    buildActionContext: fakes.buildActionContext,
  },
}))
vi.mock("../src/ads-analytics/google-read-quota", () => ({
  chargeGoogleReadQuota: fakes.charge,
}))

import { GoogleAdsException } from "@chatbotx.io/integration-google-ads"
import { listAdsNetworkChanges } from "../src/ads-network-history"
import { NETWORK_HISTORY_CALLS_PER_MINUTE } from "../src/ads-network-history/read-admission"
import { ChatbotXException } from "../src/errors"

const WORKSPACE = "1"
const CUSTOMER = "1234567890"
const NOW = new Date("2026-12-27T12:00:00.000Z")
const admin = { canSeePeople: true, now: NOW }
const member = { canSeePeople: false, now: NOW }

const metaActivity = (
  time: string,
  overrides: Record<string, unknown> = {},
) => ({
  eventTime: time,
  eventType: "update_ad_set_run_status",
  objectId: "555",
  objectName: "Spring sale",
  objectType: "AD_SET",
  actorId: "9",
  actorName: "Linh Tran",
  applicationName: "Ads Manager",
  rawExtraData: "{}",
  ...overrides,
})

const metaInput = (overrides: Record<string, unknown> = {}) => ({
  workspaceId: WORKSPACE,
  network: "meta" as const,
  adAccountId: "act_1",
  limit: 50,
  ...overrides,
})

const googleRow = (
  micros: string,
  local: string,
  overrides: Record<string, unknown> = {},
) => ({
  resourceName: `customers/${CUSTOMER}/changeEvents/${micros}~1~0`,
  changeDateTime: local,
  changeResourceType: "CAMPAIGN",
  changeResourceName: `customers/${CUSTOMER}/campaigns/777`,
  resourceChangeOperation: "UPDATE",
  clientType: "GOOGLE_ADS_WEB_CLIENT",
  userEmail: "boss@example.com",
  changedFields: ["status"],
  campaign: `customers/${CUSTOMER}/campaigns/777`,
  adGroup: null,
  ...overrides,
})

const googleInput = (overrides: Record<string, unknown> = {}) => ({
  workspaceId: WORKSPACE,
  network: "google" as const,
  limit: 50,
  ...overrides,
})

beforeEach(() => {
  resetAdsReportMocks()
  mocks.sources.current = sourcesOf({
    accounts: [account("act_1")],
    unreadSources: [],
    unusableSources: [],
  })
  fakes.activities.mockReset().mockResolvedValue({ data: [], truncated: false })
  fakes.ownChanges.mockReset().mockResolvedValue([])
  fakes.listAccounts
    .mockReset()
    .mockResolvedValue([
      { network: "google", accountKey: CUSTOMER, timezone: "Asia/Ho_Chi_Minh" },
    ])
  fakes.getSetup.mockReset().mockResolvedValue({
    readiness: "ready",
    integration: { customerId: CUSTOMER, auth: { metadata: {} } },
  })
  fakes.resolveDeveloperToken.mockReset().mockResolvedValue({
    kind: "available",
    developerToken: "dev",
    credentialId: "cred-1",
    accessLevel: "explorer",
  })
  fakes.buildActionContext.mockReset().mockResolvedValue({ ctx: true })
  fakes.charge.mockReset().mockResolvedValue({ allowed: true })
  fakes.runAction.mockReset().mockResolvedValue([])
})

describe("Meta", () => {
  test("lists the network's events newest first, in our words, origin unknown", async () => {
    fakes.activities.mockResolvedValue({
      data: [
        metaActivity("2026-12-26T09:00:00+0000"),
        metaActivity("2026-12-26T10:00:00+0000", {
          eventType: "update_ad_set_budget",
          objectId: "556",
        }),
        metaActivity("2026-12-26T08:00:00+0000", {
          eventType: "brand_new_event",
        }),
      ],
      truncated: false,
    })
    const result = await listAdsNetworkChanges(metaInput(), admin)
    expect(result.coverage).toEqual({ state: "complete" })
    expect(result.events.map((event) => event.kinds)).toEqual([
      ["budget"],
      ["status"],
      ["other"],
    ])
    expect(result.events.map((event) => event.occurredAt)).toEqual([
      "2026-12-26T10:00:00.000Z",
      "2026-12-26T09:00:00.000Z",
      "2026-12-26T08:00:00.000Z",
    ])
    expect(result.events[2]).toMatchObject({
      origin: "unknown",
      vendorType: "brand_new_event",
      level: "adSet",
    })
    expect(result.nextCursor).toBeNull()
  })

  test("asks Meta for the window and for the object, and drops what falls outside or is not wanted", async () => {
    fakes.activities.mockResolvedValue({
      data: [
        metaActivity("2026-12-26T09:00:00+0000"),
        metaActivity("2026-12-20T09:00:00+0000"),
        metaActivity("2026-12-26T09:30:00+0000", { objectId: "999" }),
      ],
      truncated: false,
    })
    const result = await listAdsNetworkChanges(
      metaInput({ level: "adSet", objectId: "555" }),
      admin,
    )
    const call = fakes.activities.mock.calls[0]?.[0]
    expect(call).toMatchObject({ adAccountId: "act_1", objectId: "555" })
    expect(call.until.toISOString()).toBe(NOW.toISOString())
    expect(call.since.toISOString()).toBe("2026-12-20T12:00:00.000Z")
    expect(result.events).toHaveLength(1)
    expect(result.events[0]?.objectId).toBe("555")
  })

  test("names are removed unless the caller may see people", async () => {
    fakes.activities.mockResolvedValue({
      data: [metaActivity("2026-12-26T09:00:00+0000")],
      truncated: false,
    })
    const hidden = await listAdsNetworkChanges(metaInput(), member)
    const shown = await listAdsNetworkChanges(metaInput(), admin)
    expect(hidden.peopleHidden).toBe(true)
    expect(hidden.events[0]?.actor).toBeNull()
    expect(JSON.stringify(hidden)).not.toContain("Linh Tran")
    expect(shown.peopleHidden).toBe(false)
    expect(shown.events[0]?.actor).toEqual({ name: "Linh Tran" })
  })

  test("a bare account number is the same account", async () => {
    await listAdsNetworkChanges(metaInput({ adAccountId: "1" }), admin)
    expect(fakes.activities.mock.calls[0]?.[0].adAccountId).toBe("act_1")
  })

  test("an account the workspace does not have is 404, but never while the account list cannot be trusted", async () => {
    await expect(
      listAdsNetworkChanges(metaInput({ adAccountId: "act_77" }), admin),
    ).rejects.toMatchObject({ code: "adAccountNotFound", httpStatusCode: 404 })
    mocks.sources.current = sourcesOf({
      accounts: [],
      accountsComplete: false,
      unreadSources: [],
      unusableSources: [],
    })
    expect(
      (await listAdsNetworkChanges(metaInput({ adAccountId: "act_77" }), admin))
        .coverage,
    ).toEqual({ state: "unavailable", reason: "providerUnavailable" })
    mocks.sources.current = sourcesOf({
      accounts: [],
      unreadSources: [],
      unusableSources: [{ id: "1" }],
    })
    expect(
      (await listAdsNetworkChanges(metaInput({ adAccountId: "act_77" }), admin))
        .coverage,
    ).toEqual({ state: "unavailable", reason: "reconnectRequired" })
    mocks.sources.current = sourcesOf({
      accounts: [],
      sources: [],
      unreadSources: [],
      unusableSources: [],
    })
    expect(
      (await listAdsNetworkChanges(metaInput({ adAccountId: "act_77" }), admin))
        .coverage,
    ).toEqual({ state: "unavailable", reason: "notConnected" })
    expect(fakes.activities).not.toHaveBeenCalled()
  })

  test("an expired connection never hides that another account list could not be read", async () => {
    mocks.sources.current = sourcesOf({
      accounts: [],
      unreadSources: [{ ref: { id: "2" }, isBlocked: false }],
      unusableSources: [{ id: "1" }],
    })
    expect(
      (await listAdsNetworkChanges(metaInput({ adAccountId: "act_77" }), admin))
        .coverage,
    ).toEqual({ state: "unavailable", reason: "providerUnavailable" })
  })

  test("Meta needs the account named", async () => {
    await expect(
      listAdsNetworkChanges(metaInput({ adAccountId: undefined }), admin),
    ).rejects.toMatchObject({ code: "adAccountRequired", httpStatusCode: 422 })
  })

  test("a failed read says why and is never an empty list", async () => {
    fakes.activities.mockRejectedValue(
      outcome({
        status: "exhausted",
        attempts: [{ reason: "permissionMissing" }],
      }),
    )
    const result = await listAdsNetworkChanges(metaInput(), admin)
    expect(result.events).toEqual([])
    expect(result.coverage).toEqual({
      state: "unavailable",
      reason: "permissionMissing",
    })
    expect(result.nextCursor).toBeNull()
  })

  test("a later page that cannot be read hands back its own cursor, so it is asked again without the pages before it", async () => {
    fakes.activities.mockResolvedValue({
      data: ["09:00:06", "09:00:05", "09:00:04", "09:00:03"].map((time) =>
        metaActivity(`2026-12-26T${time}+0000`),
      ),
      truncated: true,
    })
    const first = await listAdsNetworkChanges(metaInput({ limit: 2 }), admin)
    fakes.activities.mockRejectedValue(
      outcome({
        status: "exhausted",
        attempts: [{ reason: "permissionMissing" }],
      }),
    )
    const failed = await listAdsNetworkChanges(
      metaInput({ limit: 2, cursor: first.nextCursor }),
      admin,
    )
    expect(failed.coverage).toMatchObject({ state: "unavailable" })
    expect(failed.nextCursor).toBe(first.nextCursor)
  })

  test("an unexpected error is `providerUnavailable`, not a failed call", async () => {
    fakes.activities.mockRejectedValue(new Error("boom"))
    expect(
      (await listAdsNetworkChanges(metaInput(), admin)).coverage,
    ).toMatchObject({ state: "unavailable" })
  })

  test("every physical attempt is a counted point: a full account window refuses the read", async () => {
    const window = Math.floor(Date.now() / 1000 / 300)
    mocks.kv.set(`ads:write-points:meta:act_1:${window}`, {
      value: "9000",
      expiresAt: null,
    })
    fakes.activities.mockImplementation(
      async (args: { attempts: { onAttempt: () => Promise<void> } }) => {
        await args.attempts.onAttempt()
        return { data: [], truncated: false }
      },
    )
    const result = await listAdsNetworkChanges(metaInput(), admin)
    expect(result.coverage).toMatchObject({
      state: "unavailable",
      reason: "throttled",
    })
    expect(result.coverage).toHaveProperty("retryAfterSeconds")
  })

  test("a list cut at its bound pages by whole seconds, and the next page asks for the older part of the SAME window", async () => {
    const times = Array.from(
      { length: 6 },
      (_, index) => `2026-12-26T09:00:0${6 - index}+0000`,
    )
    fakes.activities.mockResolvedValue({
      data: times.map((time) => metaActivity(time)),
      truncated: true,
    })
    const first = await listAdsNetworkChanges(metaInput({ limit: 3 }), admin)
    // The oldest second read (09:00:01) may be incomplete: held back.
    expect(first.events.map((event) => event.occurredAt)).toEqual([
      "2026-12-26T09:00:06.000Z",
      "2026-12-26T09:00:05.000Z",
      "2026-12-26T09:00:04.000Z",
    ])
    expect(first.nextCursor).not.toBeNull()
    fakes.activities.mockClear()
    await listAdsNetworkChanges(
      metaInput({
        limit: 3,
        cursor: first.nextCursor,
        // The client sends the same filters; a different window is ignored.
        from: "2026-12-27T00:00:00.000Z",
      }),
      { ...admin, now: new Date(NOW.getTime() + 3_600_000) },
    )
    const second = fakes.activities.mock.calls[0]?.[0]
    expect(second.since.toISOString()).toBe("2026-12-20T12:00:00.000Z")
    expect(second.until.getTime()).toBeLessThan(NOW.getTime())
  })

  test("a cut list in no order we can rely on is partial and cannot be continued", async () => {
    fakes.activities.mockResolvedValue({
      data: [
        metaActivity("2026-12-26T09:00:01+0000"),
        metaActivity("2026-12-26T09:00:09+0000"),
      ],
      truncated: true,
    })
    const result = await listAdsNetworkChanges(metaInput({ limit: 1 }), admin)
    expect(result.coverage).toEqual({
      state: "partial",
      reason: "tooManyChanges",
    })
    // What was read is all there is: not trimmed to a page nobody can follow.
    expect(result.events).toHaveLength(2)
    expect(result.nextCursor).toBeNull()
  })

  test("a hint names our own change of the same kind to the same object, and both records stay", async () => {
    fakes.activities.mockResolvedValue({
      data: [metaActivity("2026-12-26T09:00:20+0000")],
      truncated: false,
    })
    fakes.ownChanges.mockResolvedValue([
      {
        id: "c1",
        createdAt: new Date("2026-12-26T09:00:10.000Z"),
        network: "meta",
        adAccountKey: "act_1",
        level: "adSet",
        objectKey: "555",
        field: "status",
        state: "applied",
        code: null,
      },
    ])
    const result = await listAdsNetworkChanges(metaInput(), admin)
    expect(result.events).toHaveLength(1)
    expect(result.events[0]?.possibleRelatedChangeIds).toEqual(["c1"])
    expect(result.events[0]?.origin).toBe("unknown")
  })

  test("a filter that matches only the cut second is read again from it, not skipped", async () => {
    const others = Array.from({ length: 299 }, (_, index) =>
      metaActivity(
        `2026-12-26T09:${String(59 - Math.floor(index / 60)).padStart(2, "0")}:${String(59 - (index % 60)).padStart(2, "0")}+0000`,
        {
          objectId: "999",
        },
      ),
    )
    const wanted = metaActivity("2026-12-26T09:55:00+0000", { objectId: "555" })
    const oldest = others.at(-1)?.eventTime ?? ""
    fakes.activities.mockResolvedValue({
      data: [...others, { ...wanted, eventTime: oldest }],
      truncated: true,
    })
    const first = await listAdsNetworkChanges(
      metaInput({ objectId: "555", level: "adSet" }),
      admin,
    )
    // The match is in the cut (oldest) second: held back, and the next page asks for that second again.
    expect(first.events).toEqual([])
    expect(first.coverage).toEqual({ state: "complete" })
    expect(first.nextCursor).not.toBeNull()
    fakes.activities.mockResolvedValue({
      data: [{ ...wanted, eventTime: oldest }],
      truncated: false,
    })
    const second = await listAdsNetworkChanges(
      metaInput({ objectId: "555", level: "adSet", cursor: first.nextCursor }),
      admin,
    )
    expect(second.events).toHaveLength(1)
    expect(second.nextCursor).toBeNull()
  })

  test("our own record being unreadable only drops the hints", async () => {
    fakes.activities.mockResolvedValue({
      data: [metaActivity("2026-12-26T09:00:20+0000")],
      truncated: false,
    })
    fakes.ownChanges.mockRejectedValue(new Error("db down"))
    const result = await listAdsNetworkChanges(metaInput(), admin)
    expect(result.events).toHaveLength(1)
    expect(result.events[0]?.possibleRelatedChangeIds).toEqual([])
  })
})

describe("admission", () => {
  test("a workspace's reads past the minute's limit are refused before the network is asked", async () => {
    for (let call = 0; call < NETWORK_HISTORY_CALLS_PER_MINUTE.meta; call++) {
      await listAdsNetworkChanges(metaInput(), admin)
    }
    fakes.activities.mockClear()
    const result = await listAdsNetworkChanges(metaInput(), admin)
    expect(fakes.activities).not.toHaveBeenCalled()
    expect(result.coverage).toMatchObject({
      state: "unavailable",
      reason: "throttled",
    })
    expect(
      (result.coverage as { retryAfterSeconds: number }).retryAfterSeconds,
    ).toBeGreaterThan(0)
  })

  test("Redis failing refuses the read (fail closed) and the network is not asked", async () => {
    mocks.failing.add("incrWithWindow")
    const result = await listAdsNetworkChanges(metaInput(), admin)
    expect(fakes.activities).not.toHaveBeenCalled()
    expect(result.coverage).toMatchObject({
      state: "unavailable",
      reason: "providerUnavailable",
    })
  })
})

describe("window and cursor", () => {
  test("a window longer than the network allows is refused", async () => {
    await expect(
      listAdsNetworkChanges(
        metaInput({
          from: "2026-12-10T00:00:00.000Z",
          to: "2026-12-27T00:00:00.000Z",
        }),
        admin,
      ),
    ).rejects.toMatchObject({ code: "windowTooLong", httpStatusCode: 422 })
  })

  test("Google keeps 30 days: an older start is refused", async () => {
    await expect(
      listAdsNetworkChanges(
        googleInput({
          from: "2026-11-01T00:00:00.000Z",
          to: "2026-11-05T00:00:00.000Z",
        }),
        admin,
      ),
    ).rejects.toMatchObject({ code: "windowTooOld", httpStatusCode: 422 })
  })

  test("an empty window is refused", async () => {
    await expect(
      listAdsNetworkChanges(
        metaInput({
          from: "2026-12-26T00:00:00.000Z",
          to: "2026-12-25T00:00:00.000Z",
        }),
        admin,
      ),
    ).rejects.toMatchObject({ code: "windowEmpty" })
  })

  test("a garbled cursor, or one from another listing, is refused", async () => {
    await expect(
      listAdsNetworkChanges(metaInput({ cursor: "not-a-cursor" }), admin),
    ).rejects.toBeInstanceOf(ChatbotXException)
    const cut = {
      data: ["09:00:06", "09:00:05", "09:00:04", "09:00:03"].map((time) =>
        metaActivity(`2026-12-26T${time}+0000`),
      ),
      truncated: true,
    }
    fakes.activities.mockResolvedValue(cut)
    const first = await listAdsNetworkChanges(metaInput({ limit: 2 }), admin)
    await expect(
      listAdsNetworkChanges(
        metaInput({
          limit: 2,
          cursor: first.nextCursor,
          adAccountId: "act_2",
        }),
        admin,
      ),
    ).rejects.toMatchObject({ code: "invalidCursor", httpStatusCode: 422 })
  })
})

describe("Google", () => {
  test("reads change_event in the account's own wall clock and reports instants", async () => {
    fakes.runAction.mockResolvedValue([
      googleRow("1", "2026-12-26 17:00:00.250000", {
        clientType: "GOOGLE_ADS_API",
      }),
      googleRow("2", "2026-12-26 18:30:00.000000", {
        changedFields: ["name", "status"],
      }),
    ])
    const result = await listAdsNetworkChanges(googleInput(), admin)
    const [call] = fakes.runAction.mock.calls
    expect(call?.[0]).toBe("getChangeEvents")
    expect(call?.[1].props).toMatchObject({
      customerId: CUSTOMER,
      limit: 301,
      from: "2026-12-20 19:00:00",
      to: "2026-12-27 19:00:00",
    })
    expect(result.events.map((event) => event.occurredAt)).toEqual([
      "2026-12-26T11:30:00.000Z",
      "2026-12-26T10:00:00.250Z",
    ])
    expect(result.events[0]).toMatchObject({
      network: "google",
      kinds: ["status", "name"],
      tool: { kind: "web", name: null },
      level: "campaign",
      objectId: "777",
      origin: "unknown",
    })
    expect(result.events[1]?.tool.kind).toBe("api")
    expect(fakes.charge).toHaveBeenCalledTimes(1)
  })

  test("an AD change belongs to the ad `adGroupId~adId`, in its history", async () => {
    fakes.runAction.mockResolvedValue([
      googleRow("1", "2026-12-26 17:00:00.000000", {
        changeResourceType: "AD",
        changeResourceName: `customers/${CUSTOMER}/ads/30`,
        adGroup: `customers/${CUSTOMER}/adGroups/20`,
        changedFields: ["finalUrls"],
      }),
    ])
    const result = await listAdsNetworkChanges(
      googleInput({ level: "ad", objectId: "20~30" }),
      admin,
    )
    expect(result.events).toHaveLength(1)
    expect(result.events[0]).toMatchObject({ level: "ad", objectId: "20~30" })
  })

  test("across a clock change the window is asked exactly and a cursor only ever moves back", async () => {
    fakes.listAccounts.mockResolvedValue([
      { network: "google", accountKey: CUSTOMER, timezone: "America/New_York" },
    ])
    // A busy account: 301 rows newer than the window's end sit in the same wall-clock hours.
    const rows = Array.from({ length: 301 }, (_, index) =>
      googleRow(String(index), "2026-11-01 07:30:00.000000"),
    )
    fakes.runAction.mockResolvedValue(rows)
    const result = await listAdsNetworkChanges(
      googleInput({
        from: "2026-10-31T12:00:00.000Z",
        to: "2026-11-01T12:00:00.000Z",
      }),
      { ...admin, now: new Date("2026-11-02T00:00:00.000Z") },
    )
    expect(fakes.runAction.mock.calls[0]?.[1].props).toMatchObject({
      from: "2026-10-31 08:00:00",
      to: "2026-11-01 07:00:00",
    })
    // Every row read is outside the real window (the repeated hour): nothing to continue from, said honestly.
    expect(result.events).toEqual([])
    expect(result.coverage).toEqual({
      state: "partial",
      reason: "tooManyChanges",
    })
    expect(result.nextCursor).toBeNull()
  })

  test("the emails are removed unless the caller may see people", async () => {
    fakes.runAction.mockResolvedValue([
      googleRow("1", "2026-12-26 17:00:00.000000"),
    ])
    const hidden = await listAdsNetworkChanges(googleInput(), member)
    expect(hidden.peopleHidden).toBe(true)
    expect(JSON.stringify(hidden)).not.toContain("boss@example.com")
  })

  test("the query is narrowed to the campaign or ad group asked for", async () => {
    await listAdsNetworkChanges(
      googleInput({ level: "campaign", objectId: "777" }),
      admin,
    )
    expect(fakes.runAction.mock.calls[0]?.[1].props).toMatchObject({
      campaignResourceName: `customers/${CUSTOMER}/campaigns/777`,
    })
    fakes.runAction.mockClear()
    await listAdsNetworkChanges(
      googleInput({ level: "adSet", objectId: "20" }),
      admin,
    )
    expect(fakes.runAction.mock.calls[0]?.[1].props).toMatchObject({
      adGroupResourceName: `customers/${CUSTOMER}/adGroups/20`,
    })
  })

  test("another customer than the connected one is 404", async () => {
    await expect(
      listAdsNetworkChanges(
        googleInput({ adAccountId: "999-999-9999" }),
        admin,
      ),
    ).rejects.toMatchObject({ code: "adAccountNotFound" })
    expect(fakes.runAction).not.toHaveBeenCalled()
  })

  test("the daily quota refuses the read without calling Google", async () => {
    fakes.charge.mockResolvedValue({ allowed: false, retryAfterSeconds: 600 })
    const result = await listAdsNetworkChanges(googleInput(), admin)
    expect(fakes.runAction).not.toHaveBeenCalled()
    expect(result.coverage).toEqual({
      state: "unavailable",
      reason: "throttled",
      retryAfterSeconds: 600,
    })
  })

  test("a read that hit its bound holds back its oldest second and continues from it", async () => {
    const rows = Array.from({ length: 301 }, (_, index) =>
      googleRow(
        String(1000 - index),
        `2026-12-26 17:${String(59 - Math.floor(index / 6)).padStart(2, "0")}:${String(
          59 - (index % 6),
        ).padStart(2, "0")}.000000`,
      ),
    )
    fakes.runAction.mockResolvedValue(rows)
    const result = await listAdsNetworkChanges(
      googleInput({ limit: 100 }),
      admin,
    )
    expect(result.events.length).toBeGreaterThanOrEqual(100)
    expect(result.nextCursor).not.toBeNull()
  })

  test("no connection, a reconnect and an unexpected error are said, never an empty list", async () => {
    fakes.getSetup.mockResolvedValue(null)
    expect(
      (await listAdsNetworkChanges(googleInput(), admin)).coverage,
    ).toEqual({ state: "unavailable", reason: "notConnected" })
    fakes.getSetup.mockResolvedValue({
      readiness: "needs_reauth",
      integration: { customerId: CUSTOMER, auth: { metadata: {} } },
    })
    expect(
      (await listAdsNetworkChanges(googleInput(), admin)).coverage,
    ).toEqual({ state: "unavailable", reason: "reconnectRequired" })
    fakes.getSetup.mockResolvedValue({
      readiness: "ready",
      integration: { customerId: CUSTOMER, auth: { metadata: {} } },
    })
    fakes.runAction.mockRejectedValue(new Error("boom"))
    expect(
      (await listAdsNetworkChanges(googleInput(), admin)).coverage,
    ).toMatchObject({ state: "unavailable", reason: "providerUnavailable" })
  })

  test("a Google failure is classified (permission), not thrown", async () => {
    fakes.runAction.mockRejectedValue(
      new GoogleAdsException({
        message: "denied",
        details: [],
        httpStatusCode: 403,
        apiStatus: "PERMISSION_DENIED",
      } as never),
    )
    const result = await listAdsNetworkChanges(googleInput(), admin)
    expect(result.coverage).toMatchObject({ state: "unavailable" })
  })

  test("without a stored time zone the customer's own is read once", async () => {
    fakes.listAccounts.mockResolvedValue([])
    fakes.runAction.mockImplementation(async (name: string) =>
      name === "getCustomerSummary"
        ? { id: CUSTOMER, timeZone: "America/New_York" }
        : [],
    )
    await listAdsNetworkChanges(googleInput(), admin)
    expect(fakes.runAction.mock.calls.map(([name]) => name)).toEqual([
      "getCustomerSummary",
      "getChangeEvents",
    ])
    expect(fakes.runAction.mock.calls[1]?.[1].props.from).toBe(
      "2026-12-20 07:00:00",
    )
  })
})
