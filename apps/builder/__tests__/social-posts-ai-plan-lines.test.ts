import { describe, expect, test } from "vitest"
import {
  countLines,
  groupByWeek,
  type PlanLine,
  weekStartOf,
} from "../src/features/social-posts-ai/lib/plan-lines"

const line = (
  date: string,
  extra: Partial<Pick<PlanLine, "status">> & { needsInput?: string } = {},
): PlanLine => ({
  date,
  errorCode: null,
  format: "image",
  id: date,
  idea: {
    brief: "b",
    channelPostId: null,
    claims: [],
    id: `idea-${date}`,
    needsInput: extra.needsInput ?? null,
    productId: null,
    source: "pageFit",
    title: `T ${date}`,
  },
  socialPostId: null,
  status: extra.status ?? "planned",
  time: "11:00",
})

describe("weekStartOf", () => {
  test.each([
    ["2026-12-07", "2026-12-07"], // a Monday
    ["2026-12-13", "2026-12-07"], // the Sunday ends the week
    ["2026-12-14", "2026-12-14"],
    ["2026-01-01", "2025-12-29"], // across the year
  ])("%s belongs to the week of %s", (date, start) => {
    expect(weekStartOf(date)).toBe(start)
  })
})

describe("groupByWeek", () => {
  const today = "2026-12-09" // Wednesday

  test("groups the lines by calendar week, in order, and says how far each week is from today's", () => {
    const weeks = groupByWeek(
      [
        line("2026-12-09"),
        line("2026-12-11"),
        line("2026-12-15"),
        line("2026-12-30"),
      ],
      today,
    )

    expect(weeks.map((w) => [w.weekStart, w.offset, w.lines.length])).toEqual([
      ["2026-12-07", 0, 2],
      ["2026-12-14", 1, 1],
      ["2026-12-28", 3, 1],
    ])
  })

  test("a plan with no line has no week", () => {
    expect(groupByWeek([], today)).toEqual([])
  })
})

describe("countLines", () => {
  const lines = [
    line("2026-12-09", { needsInput: "Which offer?" }),
    line("2026-12-10"),
    line("2026-12-11", { needsInput: "Which price?", status: "skipped" }),
    line("2026-12-12", { needsInput: "x", status: "drafted" }),
    line("2026-12-13", { status: "failed" }),
    line("2026-12-14", { status: "drafting" }),
  ]

  test("counts what the button, the progress and the amber strip say", () => {
    expect(countLines(lines)).toEqual({
      needsInput: 1, // only a line still waiting for its draft, never a skipped or written one
      planned: 2,
      total: 5, // the skipped line is not part of the plan any more
      written: 1,
    })
  })
})
