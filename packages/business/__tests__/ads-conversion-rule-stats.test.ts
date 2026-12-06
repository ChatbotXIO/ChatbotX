import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  listTimezones: vi.fn(),
  aggregateByRule: vi.fn(),
  aggregateLiveByRule: vi.fn(),
  summarizeRuleDetails: vi.fn(),
  listNames: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  conversionStatRepository: { aggregateByRule: mocks.aggregateByRule },
  conversionEventRepository: {
    aggregateLiveByRule: mocks.aggregateLiveByRule,
    summarizeRuleDetails: mocks.summarizeRuleDetails,
  },
  userRepository: { listNames: mocks.listNames },
  workspaceRepository: { listTimezones: mocks.listTimezones },
}))
vi.mock("../src/ads-conversion/service", () => ({
  adsConversionService: { list: mocks.list },
}))

const { listRuleStats } = await import("../src/ads-conversion/rule-stats")

const NOW = new Date("2026-12-05T10:00:00Z")

const rule = (
  id: string,
  updatedVia: "member" | "api" | null = null,
  updatedById: string | null = null,
) => ({ id, updatedVia, updatedById })

describe("listRuleStats", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listTimezones.mockResolvedValue([{ timezone: "UTC" }])
    mocks.aggregateByRule.mockResolvedValue([])
    mocks.aggregateLiveByRule.mockResolvedValue([])
    mocks.summarizeRuleDetails.mockResolvedValue({
      skipReasons: [],
      lastSent: [],
    })
    mocks.listNames.mockResolvedValue([])
  })

  test("a rule with no events reads all zeros and asks for no detail", async () => {
    mocks.list.mockResolvedValue([rule("1")])

    expect(await listRuleStats("ws", NOW)).toEqual([
      {
        ruleId: "1",
        sent: 0,
        skipped: 0,
        failed: 0,
        mainSkipReason: null,
        lastSentAt: null,
        lastEditor: null,
      },
    ])
    expect(mocks.summarizeRuleDetails).toHaveBeenCalledWith(
      expect.objectContaining({ skippedRuleIds: [], sentRuleIds: [] }),
    )
  })

  test("reads the 30 days before today from the daily totals and today from the raw rows", async () => {
    mocks.list.mockResolvedValue([rule("1"), rule("2")])

    await listRuleStats("ws", NOW)

    expect(mocks.aggregateByRule).toHaveBeenCalledWith({
      workspaceId: "ws",
      since: "2026-11-06",
      until: "2026-12-04",
      ruleIds: ["1", "2"],
    })
    expect(mocks.aggregateLiveByRule).toHaveBeenCalledWith({
      workspaceId: "ws",
      since: new Date("2026-12-05T00:00:00.000Z"),
      until: new Date("2026-12-05T23:59:59.999Z"),
      ruleIds: ["1", "2"],
    })
  })

  test("days and today are added; only finished outcomes count", async () => {
    mocks.list.mockResolvedValue([rule("1"), rule("2")])
    mocks.aggregateByRule.mockResolvedValue([
      { ruleId: "1", status: "sent", count: 2 },
      { ruleId: "1", status: "skipped", count: 5 },
      { ruleId: "1", status: "queued", count: 9 },
    ])
    mocks.aggregateLiveByRule.mockResolvedValue([
      { ruleId: "1", status: "sent", count: 1 },
      { ruleId: "1", status: "failed", count: 4 },
    ])

    const [first, second] = await listRuleStats("ws", NOW)

    expect(first).toMatchObject({ sent: 3, skipped: 5, failed: 4 })
    expect(second).toMatchObject({ sent: 0, skipped: 0, failed: 0 })
  })

  test("the reason and the last send are read only for rules that have them, and the most common reason wins", async () => {
    const last = new Date("2026-12-04T08:00:00Z")
    mocks.list.mockResolvedValue([rule("1"), rule("2")])
    mocks.aggregateByRule.mockResolvedValue([
      { ruleId: "1", status: "sent", count: 3 },
      { ruleId: "1", status: "skipped", count: 6 },
      { ruleId: "2", status: "failed", count: 1 },
    ])
    mocks.summarizeRuleDetails.mockResolvedValue({
      skipReasons: [
        { ruleId: "1", statusReason: "skipped_no_identity", count: 5 },
        { ruleId: "1", statusReason: "skipped_region", count: 1 },
      ],
      lastSent: [{ ruleId: "1", sentAt: last }],
    })

    const [first, second] = await listRuleStats("ws", NOW)

    expect(mocks.summarizeRuleDetails).toHaveBeenCalledWith(
      expect.objectContaining({ skippedRuleIds: ["1"], sentRuleIds: ["1"] }),
    )
    expect(first).toMatchObject({
      mainSkipReason: "noClickId",
      lastSentAt: last,
    })
    expect(second).toMatchObject({ mainSkipReason: null, lastSentAt: null })
  })

  test("a timed-out detail read leaves the reason and the last send unknown, never the counts", async () => {
    mocks.list.mockResolvedValue([rule("1")])
    mocks.aggregateByRule.mockResolvedValue([
      { ruleId: "1", status: "skipped", count: 6 },
    ])

    const [stat] = await listRuleStats("ws", NOW)

    expect(stat).toMatchObject({
      skipped: 6,
      mainSkipReason: null,
      lastSentAt: null,
    })
  })

  test("the workspace day, not UTC, decides what is today", async () => {
    mocks.listTimezones.mockResolvedValue([{ timezone: "Pacific/Kiritimati" }])
    mocks.list.mockResolvedValue([rule("1")])

    await listRuleStats("ws", NOW)

    expect(mocks.aggregateByRule).toHaveBeenCalledWith(
      expect.objectContaining({ until: "2026-12-05" }),
    )
  })

  describe("lastEditor", () => {
    test("a member who saved the rule is named", async () => {
      mocks.list.mockResolvedValue([rule("1", "member", "u1")])
      mocks.listNames.mockResolvedValue([{ id: "u1", name: "Lan" }])

      const [stat] = await listRuleStats("ws", NOW)

      expect(stat?.lastEditor).toEqual({ kind: "member", name: "Lan" })
      expect(mocks.listNames).toHaveBeenCalledWith(["u1"])
    })

    test("an API-token save reads `api`", async () => {
      mocks.list.mockResolvedValue([rule("1", "api")])

      const [stat] = await listRuleStats("ws", NOW)

      expect(stat?.lastEditor).toEqual({ kind: "api" })
    })

    test("a rule saved before the marker existed has no known editor, not `api`", async () => {
      mocks.list.mockResolvedValue([rule("1", null, null)])

      const [stat] = await listRuleStats("ws", NOW)

      expect(stat?.lastEditor).toBeNull()
    })

    test("a deleted member leaves the editor empty, not `api`", async () => {
      mocks.list.mockResolvedValue([rule("1", "member", null)])

      const [stat] = await listRuleStats("ws", NOW)

      expect(stat?.lastEditor).toBeNull()
    })

    test("a member whose name is gone leaves the editor empty", async () => {
      mocks.list.mockResolvedValue([rule("1", "member", "u9")])
      mocks.listNames.mockResolvedValue([])

      const [stat] = await listRuleStats("ws", NOW)

      expect(stat?.lastEditor).toBeNull()
    })

    test("every editor of the list is read in one keyed read", async () => {
      mocks.list.mockResolvedValue([
        rule("1", "member", "u1"),
        rule("2", "member", "u1"),
        rule("3", "member", "u2"),
        rule("4", "api"),
      ])

      await listRuleStats("ws", NOW)

      expect(mocks.listNames).toHaveBeenCalledTimes(1)
      expect(mocks.listNames).toHaveBeenCalledWith(["u1", "u2"])
    })
  })
})
