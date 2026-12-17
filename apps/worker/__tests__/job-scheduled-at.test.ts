import { describe, expect, test } from "vitest"
import { isJobReprocess, jobScheduledAt } from "../src/lib/job-scheduled-at"

describe("jobScheduledAt", () => {
  test("a job run at once is due when it was created", () => {
    expect(jobScheduledAt({ timestamp: 1000, opts: {} })).toEqual(
      new Date(1000),
    )
  })

  test("a delayed job is due after its delay, not when it was created", () => {
    expect(jobScheduledAt({ timestamp: 1000, opts: { delay: 500 } })).toEqual(
      new Date(1500),
    )
  })
})

describe("isJobReprocess", () => {
  test("a fresh delivery is not a reprocess", () => {
    expect(isJobReprocess({ attemptsMade: 0, stalledCounter: 0 })).toBe(false)
  })

  test("a thrown-error retry (attemptsMade bumped) is a reprocess", () => {
    expect(isJobReprocess({ attemptsMade: 1, stalledCounter: 0 })).toBe(true)
  })

  test("a stalled-job recovery after a crash (only stalledCounter bumped) is a reprocess", () => {
    // BullMQ's stalled checker bumps stalledCounter, never attemptsMade, so a
    // crash between recordEvent and the resume enqueue must still count as a
    // reprocess or the resume flow is lost.
    expect(isJobReprocess({ attemptsMade: 0, stalledCounter: 1 })).toBe(true)
  })
})
