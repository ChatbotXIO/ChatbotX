import { BROADCAST_DISPATCH_WINDOW_MS } from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  type InboxSendSignal,
  resolveFeedbackAction,
  spreadSpacingMs,
} from "../src/inbox-send-pacing/policy"

const signal = (overrides: Partial<InboxSendSignal> = {}): InboxSendSignal => ({
  rateLimited: false,
  usagePercent: null,
  regainAfterMs: null,
  ...overrides,
})

describe("resolveFeedbackAction", () => {
  test("a success with no usage header records nothing", () => {
    expect(resolveFeedbackAction(signal())).toBeNull()
  })

  test("usage 0 is a reading, so a good signal with it only proves headers arrive", () => {
    expect(resolveFeedbackAction(signal({ usagePercent: 0 }))).toEqual({
      isBad: false,
      hasHeader: true,
      capFactor: 1,
      pauseMs: 0,
    })
  })

  test.each([
    [74.99, false],
    [75, true],
    [89.99, true],
  ])("usage %s%% is a high-usage cut %s", (usagePercent, isBad) => {
    const action = resolveFeedbackAction(signal({ usagePercent }))
    expect(action?.isBad).toBe(isBad)
    if (isBad) {
      expect(action).toMatchObject({ capFactor: 0.8, pauseMs: 0 })
    }
  })

  test.each([
    90, 100, 250,
  ])("usage %s%% cuts the cap in half and pauses 30 s without a regain estimate", (usagePercent) => {
    expect(resolveFeedbackAction(signal({ usagePercent }))).toMatchObject({
      isBad: true,
      capFactor: 0.5,
      pauseMs: 30_000,
    })
  })

  test("a rate-limited error cuts the cap in half and pauses 60 s", () => {
    expect(resolveFeedbackAction(signal({ rateLimited: true }))).toEqual({
      isBad: true,
      hasHeader: false,
      capFactor: 0.5,
      pauseMs: 60_000,
    })
  })

  test("a regain estimate sets the pause and cuts the cap in half", () => {
    expect(
      resolveFeedbackAction(signal({ regainAfterMs: 5 * 60_000 })),
    ).toEqual({
      isBad: true,
      hasHeader: false,
      capFactor: 0.5,
      pauseMs: 5 * 60_000,
    })
  })

  test("a regain estimate beats the fallback pause of the rows it overlaps", () => {
    const action = resolveFeedbackAction(
      signal({ rateLimited: true, usagePercent: 95, regainAfterMs: 10_000 }),
    )
    expect(action).toMatchObject({
      isBad: true,
      hasHeader: true,
      capFactor: 0.5,
      pauseMs: 10_000,
    })
  })

  test("overlapping rows take the heaviest cut and the longest fallback pause", () => {
    const action = resolveFeedbackAction(
      signal({ rateLimited: true, usagePercent: 80 }),
    )
    expect(action).toMatchObject({ capFactor: 0.5, pauseMs: 60_000 })
  })

  test("a long pause is kept whole", () => {
    const threeHoursMs = 3 * 60 * 60_000
    expect(
      resolveFeedbackAction(signal({ regainAfterMs: threeHoursMs }))?.pauseMs,
    ).toBe(threeHoursMs)
  })

  test.each([
    0,
    -5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("a regain estimate of %s is not an estimate", (regainAfterMs) => {
    expect(resolveFeedbackAction(signal({ regainAfterMs }))).toBeNull()
  })

  test("a non-finite usage reading is treated as no reading", () => {
    expect(
      resolveFeedbackAction(signal({ usagePercent: Number.NaN })),
    ).toBeNull()
  })
})

describe("spreadSpacingMs", () => {
  test("spreads the rate's recipients over the window", () => {
    expect(spreadSpacingMs(500, 500)).toBe(BROADCAST_DISPATCH_WINDOW_MS / 500)
  })

  test("keeps the rate's pace when fewer recipients are left", () => {
    expect(spreadSpacingMs(10, 500)).toBe(BROADCAST_DISPATCH_WINDOW_MS / 500)
  })

  test("spreads a batch larger than the rate over the window", () => {
    expect(spreadSpacingMs(800, 500)).toBe(BROADCAST_DISPATCH_WINDOW_MS / 800)
  })

  test("never divides by zero", () => {
    expect(spreadSpacingMs(0, 0)).toBe(BROADCAST_DISPATCH_WINDOW_MS)
  })
})
