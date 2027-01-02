import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  aggregate: vi.fn(),
  findings: vi.fn(),
  analysisSources: vi.fn(),
  cache: vi.fn(),
  batch: vi.fn(),
  sources: vi.fn(),
  workspace: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  intelligenceReportRepository: {
    aggregate: mocks.aggregate,
    findings: mocks.findings,
    analysisSources: mocks.analysisSources,
  },
}))
vi.mock("@chatbotx.io/redis", () => ({
  withCache: (key: string, load: () => unknown, options: unknown) => {
    mocks.cache(key, options)
    return load()
  },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findForAuth: mocks.workspace },
}))
vi.mock("../src/conversation/member-scope", () => ({
  conversationMemberScope: { sqlWhere: () => undefined },
}))
vi.mock("../src/conversation-intelligence/service", () => ({
  conversationIntelligenceService: {
    sourceBatch: mocks.batch,
    readSources: mocks.sources,
  },
  intelligenceException: (reason: string) => new Error(reason),
}))

import {
  csvCell,
  earliestReportFrom,
  intelligenceReports,
  reportChange,
} from "../src/conversation-intelligence/reports"

const UNSCOPED_KEY = /:all$/
const input = {
  workspaceId: "1",
  from: new Date("2026-12-01"),
  to: new Date("2026-12-08"),
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.workspace.mockResolvedValue({ timezone: "Asia/Ho_Chi_Minh" })
  mocks.aggregate.mockResolvedValue([])
  mocks.findings.mockResolvedValue([])
  mocks.sources.mockResolvedValue([{ text: "source" }])
  mocks.analysisSources.mockImplementation(
    async (_workspaceId: string, ids: string[]) =>
      ids.map((id) => ({
        id,
        workspaceId: "1",
        conversationId: id,
        contactId: "7",
        findings: [finding],
        sources: [{ id }],
      })),
  )
})
test("invalid range, missing workspace and aggregation failures fail explicitly", async () => {
  await expect(
    intelligenceReports.get({ ...input, to: input.from }),
  ).rejects.toThrow("invalidRange")
  mocks.workspace.mockResolvedValue(null)
  await expect(intelligenceReports.get(input)).rejects.toThrow("forbidden")
  mocks.workspace.mockResolvedValue({ timezone: "UTC" })
  mocks.aggregate.mockRejectedValue(new Error("timeout"))
  await expect(intelligenceReports.get(input)).rejects.toThrow("timeout")
})
test("empty report has 28 cards, equal previous duration and no misleading current comparison", async () => {
  const report = await intelligenceReports.get(input)
  expect(report.cards).toHaveLength(28)
  expect(report.previousFrom).toEqual(new Date("2026-11-24"))
  expect(report.cards.find((card) => card.id === "I1")?.previous).toBeNull()
  expect(report.cards.find((card) => card.id === "O1")?.previous).toBe(0)
})
test("an analysis the retention scan removed takes its derived issues, aliases, commitments and events with it", async () => {
  const report = await intelligenceReports.get(input)
  for (const id of ["O1", "I1", "C3", "O3"]) {
    expect(report.cards.find((card) => card.id === id)?.value).toBe(0)
  }
})
const finding = {
  code: "UNANSWERED_QUESTION",
  status: "OPEN",
  title: "Quoted customer text",
  reason: "reason",
  suggestedAction: "action",
}
test("edited sources hide only the finding text; the counts keep the analysis, like the other dashboards", async () => {
  mocks.aggregate.mockResolvedValue([
    { metric: "O6", label: "RESOLVED", value: 1, current: true },
  ])
  mocks.findings.mockResolvedValue([{ id: "4", ordinal: 1 }])
  let report = await intelligenceReports.get(input)
  expect(report.cards.find((card) => card.id === "B4")?.value).toBe(1)
  // The finding's source analysis is the only one whose sources are read.
  expect(mocks.analysisSources).toHaveBeenCalledWith(
    expect.objectContaining({ workspaceId: "1" }),
    ["4"],
  )
  mocks.sources.mockResolvedValue(null)
  report = await intelligenceReports.get(input)
  expect(report.cards.find((card) => card.id === "B4")?.value).toBe(0)
  expect(report.cards.find((card) => card.id === "B4")?.rows).toEqual([])
  expect(report.cards.find((card) => card.id === "O1")?.value).toBe(1)
  expect(report.cards.find((card) => card.id === "B1")?.value).toBe(1)
})
test("an analysis without findings never has its sources read", async () => {
  mocks.aggregate.mockResolvedValue([
    { metric: "O6", label: "RESOLVED", value: 1, current: true },
  ])
  await intelligenceReports.get(input)
  expect(mocks.analysisSources).not.toHaveBeenCalled()
  expect(mocks.batch).not.toHaveBeenCalled()
})
test("reports are cached two minutes per filter and member scope, and export reads the same entry", async () => {
  await intelligenceReports.get({
    ...input,
    inboxIds: ["9", "8"],
    scope: { chatScope: "assigned", userId: "7", teamIds: ["b", "a"] },
  })
  expect(mocks.cache).toHaveBeenLastCalledWith(
    `summary:conversation-intelligence:reports:1:v2:Asia/Ho_Chi_Minh:2026-11-24T00:00:00.000Z:${input.from.toISOString()}:${input.to.toISOString()}:8,9::assigned:7:a,b`,
    { ttl: 120, tags: ["conversation-intelligence:reports:1"] },
  )
  await intelligenceReports.export(input)
  expect(mocks.cache).toHaveBeenLastCalledWith(
    expect.stringMatching(UNSCOPED_KEY),
    expect.objectContaining({ ttl: 120 }),
  )
})
test("source-valid rows and standalone promises contribute while preserving filters", async () => {
  mocks.aggregate.mockResolvedValue([
    { metric: "O6", label: "RESOLVED", value: 1, current: true },
    { metric: "C6", label: "UNKNOWN", value: 1, current: true },
  ])
  const report = await intelligenceReports.get({
    ...input,
    channels: ["web"],
    inboxIds: ["9"],
  })
  expect(mocks.aggregate).toHaveBeenCalledWith(
    expect.objectContaining({ channels: ["web"], inboxIds: ["9"] }),
    expect.any(Date),
  )
  expect(report.cards.find((card) => card.id === "O1")?.value).toBe(1)
  expect(report.cards.find((card) => card.id === "C3")?.value).toBe(1)
  const csv = await intelligenceReports.export(input)
  expect(csv.content).toContain('"O1","period","count","1"')
  expect(csv.contentType).toBe("text/csv;charset=utf-8")
})
test("CSV quoting handles delimiters, quotes, formula prefixes and Unicode", () => {
  expect(csvCell('hello,"world"')).toBe('"hello,""world"""')
  expect(csvCell("=SUM(1,2)")).toBe('"\'=SUM(1,2)"')
  expect(csvCell("  @command")).toBe('"\'  @command"')
  expect(csvCell(-78.8)).toBe('"-78.8"')
  expect(csvCell("-1+1")).toBe('"\'-1+1"')
  expect(csvCell("Khách hàng")).toBe('"Khách hàng"')
})

test("90 calendar days crossing daylight saving are allowed; longer periods are rejected", async () => {
  mocks.workspace.mockResolvedValue({ timezone: "America/New_York" })
  const report = await intelligenceReports.get({
    ...input,
    from: new Date("2026-09-01T04:00:00Z"),
    to: new Date("2026-11-30T05:00:00Z"),
  })
  expect(report.previousFrom).toEqual(new Date("2026-06-03T04:00:00Z"))
  await expect(
    intelligenceReports.get({
      ...input,
      from: new Date("2026-09-01T04:00:00Z"),
      to: new Date("2026-12-01T05:00:00Z"),
    }),
  ).rejects.toThrow("invalidRange")
})

test("10,000 events fit and the previous period spans local DST midnight", async () => {
  mocks.workspace.mockResolvedValue({ timezone: "America/New_York" })
  mocks.aggregate.mockResolvedValue([
    { metric: "O3", value: 10_000, label: null, current: true },
  ])
  const report = await intelligenceReports.get({
    ...input,
    from: new Date("2026-03-08T05:00:00Z"),
    to: new Date("2026-03-09T04:00:00Z"),
  })
  expect(report.cards.find((card) => card.id === "O3")?.value).toBe(10_000)
  expect(report.previousFrom.toISOString()).toBe("2026-03-07T05:00:00.000Z")
  expect(mocks.aggregate).toHaveBeenCalledWith(
    expect.objectContaining({ previousFrom: report.previousFrom }),
    expect.any(Date),
  )
})

// Verification evidence and orphaned detections are checked against real SQL in conversation-intelligence-reports-db.
test("rejects 91 workspace days even when the elapsed time fits the DST allowance", async () => {
  await expect(
    intelligenceReports.get({
      ...input,
      from: new Date("2026-01-01"),
      to: new Date("2026-04-02"),
    }),
  ).rejects.toThrow("invalidRange")
  expect(mocks.aggregate).not.toHaveBeenCalled()
})

test("relative changes use a nonzero previous period, never the current snapshot", async () => {
  mocks.aggregate.mockResolvedValue([
    { metric: "O6", current: true, value: 1, label: "UNRESOLVED" },
    {
      metric: "I7",
      current: true,
      value: 51,
      label: "2026-12-01",
      series: "new",
    },
    {
      metric: "I7",
      current: false,
      value: 264,
      label: "2026-11-26",
      series: "new",
    },
    { metric: "O3", current: true, value: 7, label: null },
    { metric: "O3", current: false, value: 33, label: null },
  ])
  const report = await intelligenceReports.get(input)
  const byId = new Map(report.cards.map((card) => [card.id, card]))
  expect(byId.get("I5")).toMatchObject({
    value: 51,
    previous: 264,
    change: { kind: "percent", value: -80.7 },
  })
  expect(byId.get("O3")).toMatchObject({
    value: 7,
    previous: 33,
    change: { kind: "percent", value: -78.8 },
  })
  // A current-state card has no previous period to compare with.
  expect(byId.get("I1")?.change).toEqual({ kind: "unavailable", value: null })
  expect(byId.get("O1")?.change).toEqual({ kind: "new", value: null })
})

test("deleted detections cannot contribute to a surviving issue or CSV", async () => {
  mocks.aggregate.mockResolvedValue([
    { metric: "I8", label: "HIGH", current: true, value: 1 },
    { metric: "O2", value: 0, denominator: 1, current: true, label: null },
  ])
  const report = await intelligenceReports.get(input)
  expect(report.cards.find((card) => card.id === "I1")?.value).toBe(1)
  for (const id of ["O2", "O3", "I6"]) {
    expect(report.cards.find((card) => card.id === id)?.value).toBe(0)
  }
  expect((await intelligenceReports.export(input)).content).toContain(
    '"O3","period","count","0"',
  )
})

test("reads finding sources in bounded windows, however many conversations have findings", async () => {
  const conversations = Array.from({ length: 101 }, (_, i) => String(i + 10))
  const positions = conversations.map((id) => ({ id, ordinal: 1 }))
  mocks.findings.mockImplementation((_input, _now, { after, limit }) => {
    const start = after ? conversations.indexOf(after.id) + 1 : 0
    return positions.slice(start, start + limit + 1)
  })
  const report = await intelligenceReports.get(input)
  expect(
    report.cards
      .find((card) => card.id === "B4")
      ?.rows.map((row) => row.conversationId),
  ).toEqual(conversations)
  expect(
    mocks.analysisSources.mock.calls.map((call) => call[1].length),
  ).toEqual([50, 50, 1])
  expect(mocks.batch.mock.calls.map((call) => call[1].length)).toEqual([
    50, 50, 1,
  ])
  expect(mocks.sources).toHaveBeenCalledTimes(101)
  const csv = await intelligenceReports.export({ ...input, cardIds: ["B4"] })
  expect(
    csv.content
      .split("\r\n")
      .slice(1)
      .map((line) => line.split(",")[13]),
  ).toEqual(conversations.map(csvCell))
})
test("a handled commitment keeps counting after its source analysis is removed", async () => {
  mocks.aggregate.mockResolvedValue([
    {
      metric: "C5",
      current: true,
      label: "2026-12-03",
      series: "verified",
      value: 1,
    },
  ])
  const report = await intelligenceReports.get(input)
  expect(report.cards.find((card) => card.id === "C2")?.value).toBe(1)
  expect(report.cards.find((card) => card.id === "C3")?.value).toBe(0)
})

test("changes show rate points, New from zero, 0% for zero to zero, and unavailable without a prior value", () => {
  expect(reportChange({ unit: "percent", value: 80 }, 75)).toEqual({
    kind: "points",
    value: 5,
  })
  expect(reportChange({ unit: "count", value: 3 }, 0)).toEqual({
    kind: "new",
    value: null,
  })
  expect(reportChange({ unit: "count", value: 0 }, 0)).toEqual({
    kind: "percent",
    value: 0,
  })
  expect(reportChange({ unit: "count", value: 12 }, 10)).toEqual({
    kind: "percent",
    value: 20,
  })
  expect(reportChange({ unit: "hours", value: 8 }, 10)).toEqual({
    kind: "percent",
    value: -20,
  })
  expect(reportChange({ unit: "count", value: 3 }, null)).toEqual({
    kind: "unavailable",
    value: null,
  })
  expect(reportChange({ unit: "percent", value: null }, 50)).toEqual({
    kind: "unavailable",
    value: null,
  })
})
test("a range may start at most two years ago in the workspace timezone", async () => {
  const now = new Date("2026-12-31T03:00:00Z")
  // 10:00 on 31 December in Ho Chi Minh City: the bound is local midnight.
  expect(earliestReportFrom("Asia/Ho_Chi_Minh", now)).toEqual(
    new Date("2024-12-30T17:00:00Z"),
  )
  const from = new Date(
    earliestReportFrom("Asia/Ho_Chi_Minh").getTime() - 86_400_000,
  )
  await expect(
    intelligenceReports.get({
      ...input,
      from,
      to: new Date(from.getTime() + 7 * 86_400_000),
    }),
  ).rejects.toThrow("invalidRange")
  expect(mocks.aggregate).not.toHaveBeenCalled()
})
test("exporting one card writes only its rows, the change columns and a card file name", async () => {
  const csv = await intelligenceReports.export({ ...input, cardIds: ["O1"] })
  const lines = csv.content.split("\r\n")
  expect(lines[0]).toContain('"previous","change","changeKind"')
  expect(lines.slice(1).every((line) => line.startsWith('"O1"'))).toBe(true)
  expect(lines).toHaveLength(2)
  expect(csv.filename).toBe(
    "conversation-intelligence-O1-2026-12-01-2026-12-08.csv",
  )
  const all = await intelligenceReports.export(input)
  expect(all.filename).toBe(
    "conversation-intelligence-2026-12-01-2026-12-08.csv",
  )
})

test("summary never loads findings and page caches vary by workspace, scope and order", async () => {
  await intelligenceReports.get({ ...input, summaryOnly: true })
  expect(mocks.findings).not.toHaveBeenCalled()
  mocks.findings.mockResolvedValue([
    { id: "9", ordinal: 2 },
    { id: "9", ordinal: 1 },
  ])
  const page = await intelligenceReports.findings({ ...input, limit: 1 })
  expect(page.rows).toEqual([])
  expect(page.nextCursor).toBeTruthy()
  await intelligenceReports.findings({
    ...input,
    limit: 1,
    cursor: page.nextCursor ?? undefined,
  })
  await intelligenceReports.findings({ ...input, limit: 1, workspaceId: "2" })
  await intelligenceReports.findings({
    ...input,
    limit: 1,
    ascending: true,
    sort: "contactId",
  })
  await intelligenceReports.findings({
    ...input,
    limit: 1,
    scope: { chatScope: "none", userId: "7", teamIds: [] },
  })
  expect(new Set(mocks.cache.mock.calls.map(([key]) => key)).size).toBe(6)
  await expect(
    intelligenceReports.findings({
      ...input,
      cursor: "0:9999999999999999999:1",
    }),
  ).rejects.toThrow("invalidRange")
})
