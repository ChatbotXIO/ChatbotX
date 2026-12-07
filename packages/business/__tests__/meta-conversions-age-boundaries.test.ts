import { afterEach, describe, expect, test, vi } from "vitest"
import { validateEventAge } from "../src/meta-conversions/event-kind"
import { resendRefusalOf, retryRefusalOf } from "../src/meta-conversions/retry"

const NOW = new Date("2026-12-07T12:00:00.000Z")
const SECOND = 1000
const DAY = 24 * 60 * 60 * SECOND

const failedEvent = (
  actionSource: "business_messaging" | "physical_store",
  occurredAt: Date,
) => ({
  actionSource,
  occurredAt,
  capiStatus: "failed" as const,
  capiError: "provider refused",
})

describe.each([
  ["chat", "business_messaging" as const, 7],
  ["in-store", "physical_store" as const, 62],
])("%s event age boundary", (_label, actionSource, days) => {
  afterEach(() => vi.useRealTimers())

  test.each([
    ["one second inside", -SECOND, null],
    ["exactly at", 0, null],
    ["one second outside", SECOND, "eventTooOld"],
  ])("readiness accepts/refuses %s the window", (_case, delta, code) => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const occurredAt = new Date(Date.now() - days * DAY - delta)

    expect(
      validateEventAge(occurredAt, actionSource, new Date())?.code ?? null,
    ).toBe(code)
  })

  test.each([
    ["one second inside", -SECOND, null],
    ["exactly at", 0, null],
    ["one second outside", SECOND, "tooOld"],
  ])("retry and resend accept/refuse %s the window", (_case, delta, refusal) => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const occurredAt = new Date(Date.now() - days * DAY - delta)
    const event = failedEvent(actionSource, occurredAt)

    expect(retryRefusalOf(event, new Date())).toBe(refusal)
    expect(
      resendRefusalOf({ ...event, source: "offline" }, new Date(), null),
    ).toBe(refusal)
  })
})
