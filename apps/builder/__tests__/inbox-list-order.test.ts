import { describe, expect, test } from "vitest"
import { compareInboxRows } from "../src/features/conversations/lib/inbox-list-order"

const row = (id: string, at: number | null, replied: number | null = null) => ({
  id,
  lastActivityAt: at === null ? null : new Date(at),
  contactRepliedAt: replied === null ? null : new Date(replied),
})

describe("inbox list order", () => {
  test("recentActivity: newest first, no activity last, id breaks ties numerically", () => {
    const rows = [row("9", null), row("2", 5), row("10", 5), row("1", 9)]
    expect(
      rows.sort(compareInboxRows("recentActivity")).map((r) => r.id),
    ).toEqual(["1", "10", "2", "9"])
  })

  test("waitingLongest: oldest unanswered first, ties by id ascending", () => {
    const rows = [row("3", 0, 8), row("10", 0, 4), row("2", 0, 4)]
    expect(
      rows.sort(compareInboxRows("waitingLongest")).map((r) => r.id),
    ).toEqual(["2", "10", "3"])
  })
})
