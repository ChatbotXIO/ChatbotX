import { describe, expect, test } from "vitest"
import { botResumeCountdown } from "../bot-state"

const HOUR = 60 * 60 * 1000

describe("botResumeCountdown", () => {
  test.each([
    [
      5 * HOUR + 12 * 60 * 1000,
      [
        ["hours", 5],
        ["minutes", 12],
      ],
    ],
    [7 * 60 * 1000, [["minutes", 7]]],
    [10, [["minutes", 1]]],
    [
      (2 * 24 + 3) * HOUR + 59 * 60 * 1000,
      [
        ["days", 2],
        ["hours", 3],
      ],
    ],
  ])("%d ms", (msLeft, expected) => {
    expect(botResumeCountdown(msLeft).map((p) => [p.unit, p.count])).toEqual(
      expected,
    )
  })
})
