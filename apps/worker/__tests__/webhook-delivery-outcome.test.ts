import { describe, expect, test } from "vitest"
import {
  type DeliveryOutcome,
  toFailureSettlement,
} from "../src/webhook-delivery/outcome"

describe("toFailureSettlement", () => {
  const now = new Date("2026-01-01T00:00:00.000Z")
  const retryDelaysSeconds = [60, 600]
  const retry = (retryAfterSeconds: number | null): DeliveryOutcome => ({
    kind: "retry",
    status: 503,
    retryAfterSeconds,
    error: "boom",
  })
  const run = (attemptCount: number, outcome: DeliveryOutcome) =>
    toFailureSettlement({
      attemptCount,
      now,
      retryDelaysSeconds,
      outcome: outcome as Exclude<DeliveryOutcome, { kind: "succeeded" }>,
    })
  const secondsAhead = (settlement: ReturnType<typeof run>) =>
    settlement.outcome === "retry"
      ? (settlement.nextAttemptAt.getTime() - now.getTime()) / 1000
      : undefined

  test("spends the scheduled delay of the attempt that just failed", () => {
    expect(secondsAhead(run(1, retry(null)))).toBe(60)
    expect(secondsAhead(run(2, retry(null)))).toBe(600)
  })

  test("the third failure is final", () => {
    expect(run(3, retry(null))).toMatchObject({
      outcome: "failed",
      lastResponseStatus: 503,
      lastError: "boom",
    })
  })

  test("Retry-After wins only when longer than the schedule, and is capped at 1h", () => {
    expect(secondsAhead(run(1, retry(10)))).toBe(60)
    expect(secondsAhead(run(1, retry(300)))).toBe(300)
    expect(secondsAhead(run(1, retry(86_400)))).toBe(3600)
  })

  test("a failure that is not retryable fails at once, whatever attempt it is", () => {
    expect(
      run(1, {
        kind: "failed",
        status: 400,
        error: "The endpoint answered 400",
      }),
    ).toMatchObject({ outcome: "failed", lastResponseStatus: 400 })
  })
})
