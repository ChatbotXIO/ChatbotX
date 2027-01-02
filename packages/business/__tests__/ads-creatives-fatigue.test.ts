import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { mocks, resetAdsReportMocks } from "./helpers/ads-report-harness"

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  ...(await import("./helpers/ads-report-harness")).insightReadsModule,
}))

import {
  CREATIVE_FATIGUE_RULES,
  fatigueWindowsOf,
  judgeFatigue,
  readCreativeFatigue,
  type WindowSums,
} from "../src/ads-creatives/fatigue"

const TIMEZONE = "Asia/Ho_Chi_Minh"
const NOW = new Date("2026-06-08T10:10:00Z")

const sums = (
  clicks: number,
  impressions: number,
  missingDays = 0,
): WindowSums => ({ clicks, impressions, missingDays })

describe("fatigueWindowsOf", () => {
  test("two complete 7-day windows ending yesterday in the account's timezone", () => {
    expect(fatigueWindowsOf(NOW, TIMEZONE)).toEqual({
      last: { from: "2026-06-01", to: "2026-06-07" },
      previous: { from: "2026-05-25", to: "2026-05-31" },
    })
  })

  test("yesterday is the account's yesterday, not the server's or the workspace's", () => {
    const instant = new Date("2026-06-08T18:00:00Z")

    expect(fatigueWindowsOf(instant, "Asia/Ho_Chi_Minh").last.to).toBe(
      "2026-06-08",
    )
    expect(fatigueWindowsOf(instant, "America/Los_Angeles").last.to).toBe(
      "2026-06-07",
    )
  })

  test.each([
    [
      "the clocks go forward (a 23-hour day)",
      "2026-03-09T12:00:00Z",
      "2026-03-08",
    ],
    [
      "the clocks go back (a 25-hour day)",
      "2026-11-02T12:00:00Z",
      "2026-11-01",
    ],
  ])("a window is seven calendar days when %s is inside it", (_name, now, lastTo) => {
    const windows = fatigueWindowsOf(new Date(now), "America/New_York")

    expect(windows.last.to).toBe(lastTo)
    const days = (window: { from: string; to: string }) =>
      (Date.parse(`${window.to}T00:00:00Z`) -
        Date.parse(`${window.from}T00:00:00Z`)) /
        86_400_000 +
      1
    expect(days(windows.last)).toBe(7)
    expect(days(windows.previous)).toBe(7)
    expect(
      (Date.parse(`${windows.last.from}T00:00:00Z`) -
        Date.parse(`${windows.previous.to}T00:00:00Z`)) /
        86_400_000,
    ).toBe(1)
  })
})

describe("judgeFatigue", () => {
  test("a fall of 30 % or more with enough impressions in both windows is wearing out", () => {
    expect(
      judgeFatigue({ last: sums(35, 5000), previous: sums(50, 5000) }),
    ).toMatchObject({
      state: "wearingOut",
      lastCtr: expect.closeTo(0.7),
      previousCtr: 1,
    })
  })

  test("just under the drop stays steady, and a rise is steady", () => {
    expect(
      judgeFatigue({ last: sums(36, 5000), previous: sums(50, 5000) }).state,
    ).toBe("steady")
    expect(
      judgeFatigue({ last: sums(80, 5000), previous: sums(50, 5000) }).state,
    ).toBe("steady")
  })

  test("too few impressions in either window is unknown, not a verdict", () => {
    const few = CREATIVE_FATIGUE_RULES.minImpressions - 1

    expect(
      judgeFatigue({ last: sums(1, few), previous: sums(50, 5000) }),
    ).toMatchObject({ state: "unknown", reason: "notEnoughImpressions" })
    expect(
      judgeFatigue({ last: sums(35, 5000), previous: sums(1, few) }),
    ).toMatchObject({ state: "unknown", reason: "notEnoughImpressions" })
  })

  test("a zero baseline (no clicks in the earlier window) has no CTR to fall from", () => {
    expect(
      judgeFatigue({ last: sums(0, 5000), previous: sums(0, 5000) }),
    ).toMatchObject({
      state: "unknown",
      reason: "noBaselineClicks",
      previousCtr: 0,
    })
  })

  test("a genuine zero of clicks in the last window is a real fall, not missing data", () => {
    expect(
      judgeFatigue({ last: sums(0, 5000), previous: sums(50, 5000) }),
    ).toMatchObject({ state: "wearingOut", lastCtr: 0 })
  })

  test("a stored day without clicks or impressions makes a partial sum: unknown, never a CTR", () => {
    const missing = judgeFatigue({
      last: sums(1, 9000, 2),
      previous: sums(50, 5000),
    })

    expect(missing).toMatchObject({
      state: "unknown",
      reason: "missingMetrics",
      lastCtr: null,
      previousCtr: null,
    })
    expect(
      judgeFatigue({ last: sums(35, 5000), previous: sums(50, 5000, 1) })
        .reason,
    ).toBe("missingMetrics")
  })
})

describe("readCreativeFatigue", () => {
  const state = (
    overrides: {
      isActive?: boolean
      dataAsOf?: string
      lastCorrectionAt?: string
      timezone?: string
    } = {},
  ) => ({
    account: {
      id: "10",
      timezone: overrides.timezone ?? TIMEZONE,
      currency: "USD",
      isActive: overrides.isActive ?? true,
    },
    coverage: {
      coveredFromAt: new Date("2026-04-30T17:00:00Z"),
      coveredToAt: new Date("2026-06-08T17:00:00Z"),
      accountTimezone: overrides.timezone ?? TIMEZONE,
      dataAsOf: new Date(overrides.dataAsOf ?? "2026-06-08T10:00:00Z"),
      lastCorrectionAt: new Date(
        overrides.lastCorrectionAt ?? "2026-06-08T09:00:00Z",
      ),
    },
    cadenceMinutes: 30,
  })
  const windowRow = (
    adId: string,
    overrides: Partial<Record<string, string | number | null>> = {},
  ) => ({
    entityKey: adId,
    lastClicks: "35",
    lastImpressions: "5000",
    lastMissing: 0,
    previousClicks: "50",
    previousImpressions: "5000",
    previousMissing: 0,
    ...overrides,
  })
  const read = (
    creatives: Record<string, string[]> = { c1: ["1"] },
    now = NOW,
  ) =>
    readCreativeFatigue({
      workspaceId: "1",
      adAccountId: "act_1",
      accountTimezone: TIMEZONE,
      adKeysByCreative: new Map(Object.entries(creatives)),
      now,
    })

  beforeEach(() => {
    resetAdsReportMocks()
    Reflect.deleteProperty(process.env, "ADS_INSIGHTS_READ_ENABLED")
  })
  afterEach(() => {
    Reflect.deleteProperty(process.env, "ADS_INSIGHTS_READ_ENABLED")
  })

  test("covered windows are read for the creative's scoped ads only and summed over them", async () => {
    mocks.storedStates.mockResolvedValue(new Map([["act_1", state()]]))
    mocks.storedCtrWindows.mockResolvedValue([
      windowRow("1", {
        lastClicks: "10",
        lastImpressions: "2500",
        previousClicks: "25",
        previousImpressions: "2500",
      }),
      windowRow("2", {
        lastClicks: "25",
        lastImpressions: "2500",
        previousClicks: "25",
        previousImpressions: "2500",
      }),
    ])

    const fatigues = await read({ c1: ["1", "2"], c2: ["3"] })

    expect(mocks.storedCtrWindows).toHaveBeenCalledTimes(1)
    expect(mocks.storedCtrWindows.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "1",
      advertisingAccountId: "10",
      entityKeys: ["1", "2", "3"],
      fromDate: "2026-05-25",
      toDate: "2026-06-07",
      lastFromDate: "2026-06-01",
    })
    expect(fatigues.get("c1")).toMatchObject({
      state: "wearingOut",
      lastCtr: expect.closeTo(0.7),
      previousCtr: 1,
      accountTimezone: TIMEZONE,
      ruleVersion: CREATIVE_FATIGUE_RULES.ruleVersion,
      windows: { last: { from: "2026-06-01", to: "2026-06-07" } },
    })
    // An ad with no stored day is a creative with no delivery: a real zero, so too few impressions.
    expect(fatigues.get("c2")).toMatchObject({
      state: "unknown",
      reason: "notEnoughImpressions",
    })
  })

  test("windows the stored days do not cover are not read: notCovered", async () => {
    mocks.storedStates.mockResolvedValue(
      new Map([
        [
          "act_1",
          {
            ...state(),
            coverage: {
              ...state().coverage,
              coveredFromAt: new Date("2026-06-01T00:00:00Z"),
            },
          },
        ],
      ]),
    )

    const fatigues = await read()

    expect(fatigues.get("c1")).toMatchObject({
      state: "unknown",
      reason: "notCovered",
    })
    expect(mocks.storedCtrWindows).not.toHaveBeenCalled()
  })

  test.each([
    ["an account we do not know", new Map()],
    ["an inactive account", new Map([["act_1", state({ isActive: false })]])],
    [
      "a stored zone that is not the account's",
      new Map([
        [
          "act_1",
          {
            ...state(),
            account: { ...state().account, timezone: "America/New_York" },
          },
        ],
      ]),
    ],
  ])("%s is notCovered", async (_name, states) => {
    mocks.storedStates.mockResolvedValue(states)

    expect((await read()).get("c1")).toMatchObject({ reason: "notCovered" })
    expect(mocks.storedCtrWindows).not.toHaveBeenCalled()
  })

  test("late stored days (the sync is behind) give no verdict: stale, with when they were read", async () => {
    mocks.storedStates.mockResolvedValue(
      new Map([
        [
          "act_1",
          state({
            dataAsOf: "2026-06-08T01:00:00Z",
            lastCorrectionAt: "2026-06-05T00:00:00Z",
          }),
        ],
      ]),
    )

    const fatigue = (await read()).get("c1")

    expect(fatigue).toMatchObject({ state: "unknown", reason: "stale" })
    expect(fatigue?.dataAsOf).not.toBeUndefined()
    expect(mocks.storedCtrWindows).not.toHaveBeenCalled()
  })

  test("the windows are cut in the zone the stored days were cut in", async () => {
    mocks.storedStates.mockResolvedValue(
      new Map([["act_1", state({ timezone: "America/Los_Angeles" })]]),
    )
    mocks.storedCtrWindows.mockResolvedValue([windowRow("1")])

    const fatigue = (
      await read({ c1: ["1"] }, new Date("2026-06-08T18:00:00Z"))
    ).get("c1")

    // 2026-06-08T18:00Z is still 2026-06-08 in Los Angeles: yesterday is the 7th.
    expect(fatigue?.windows.last.to).toBe("2026-06-07")
    expect(fatigue?.accountTimezone).toBe("America/Los_Angeles")
  })

  test("a day with no clicks value among the ads is missingMetrics; all-null is too; a real zero is a real fall", async () => {
    mocks.storedStates.mockResolvedValue(new Map([["act_1", state()]]))
    mocks.storedCtrWindows.mockResolvedValue([
      windowRow("1", { lastClicks: "35", lastMissing: 1 }),
      windowRow("2", {
        lastClicks: null,
        lastImpressions: null,
        lastMissing: 7,
        previousClicks: null,
        previousImpressions: null,
        previousMissing: 7,
      }),
      windowRow("3", { lastClicks: "0" }),
    ])

    const fatigues = await read({ mixed: ["1"], allNull: ["2"], zero: ["3"] })

    expect(fatigues.get("mixed")).toMatchObject({ reason: "missingMetrics" })
    expect(fatigues.get("allNull")).toMatchObject({ reason: "missingMetrics" })
    expect(fatigues.get("zero")).toMatchObject({
      state: "wearingOut",
      lastCtr: 0,
    })
  })

  test("the switch that turns the stored reads off, or a store that fails, leaves the card without a verdict", async () => {
    process.env.ADS_INSIGHTS_READ_ENABLED = "false"
    expect((await read()).get("c1")).toMatchObject({ reason: "notCovered" })
    expect(mocks.storedStates).not.toHaveBeenCalled()

    Reflect.deleteProperty(process.env, "ADS_INSIGHTS_READ_ENABLED")
    mocks.storedStates.mockRejectedValue(new Error("db down"))
    expect((await read()).get("c1")).toMatchObject({
      state: "unknown",
      reason: "notCovered",
    })
  })
})
