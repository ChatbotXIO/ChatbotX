import { describe, expect, test } from "vitest"
import { jobScheduledAt } from "../src/lib/job-scheduled-at"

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
