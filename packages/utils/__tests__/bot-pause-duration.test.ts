import { describe, expect, test } from "vitest"
import {
  BOT_PAUSE_MAX_DURATION_MS,
  botPauseDurationSchema,
  botResumeAtForDuration,
} from "../src/conversation"

const now = new Date("2026-01-01T00:00:00.000Z")

describe("botResumeAtForDuration", () => {
  test.each([
    [{ unit: "minutes", amount: 30 }, 30 * 60_000],
    [{ unit: "hours", amount: 2 }, 2 * 3_600_000],
    [{ unit: "days", amount: 3 }, 3 * 86_400_000],
  ] as const)("adds %j to now", (duration, ms) => {
    expect(botResumeAtForDuration(duration, now)?.getTime()).toBe(
      now.getTime() + ms,
    )
  })

  test("forever has no resume time", () => {
    expect(botResumeAtForDuration({ unit: "forever" }, now)).toBeNull()
  })
})

describe("botPauseDurationSchema", () => {
  test.each([
    [{ unit: "hours", amount: 1 }],
    [{ unit: "days", amount: 365 }],
    [{ unit: "minutes", amount: BOT_PAUSE_MAX_DURATION_MS / 60_000 }],
    [{ unit: "forever" }],
    [{ unit: "forever", amount: 2 }],
  ])("accepts %j", (value) => {
    expect(botPauseDurationSchema.safeParse(value).success).toBe(true)
  })

  test.each([
    [{ unit: "hours" }],
    [{ unit: "hours", amount: 0 }],
    [{ unit: "hours", amount: 1.5 }],
    [{ unit: "days", amount: 366 }],
    [{ unit: "weeks", amount: 1 }],
  ])("rejects %j", (value) => {
    expect(botPauseDurationSchema.safeParse(value).success).toBe(false)
  })
})
