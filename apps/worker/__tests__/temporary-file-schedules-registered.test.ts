import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockUpsertJobScheduler, envState } = vi.hoisted(() => ({
  mockUpsertJobScheduler: vi.fn(async () => undefined),
  envState: { NEXT_PUBLIC_EDITION: "community" },
}))

class FakeQueue {
  upsertJobScheduler = mockUpsertJobScheduler
  removeJobScheduler = vi.fn(async () => undefined)
}

vi.mock("bullmq", () => ({ Queue: FakeQueue }))
// Every job name is its own key, so a name the register file forgets shows up as a missing scheduler.
vi.mock("@chatbotx.io/worker-config", () => ({
  PURGE_BROADCASTS_INTERVAL_MINUTES: 5,
  PURGE_WORKSPACES_INTERVAL_MINUTES: 10,
  ScheduleJobData: new Proxy({}, { get: (_target, key) => String(key) }),
  scheduleQueue: new FakeQueue(),
}))
vi.mock("../src/env", () => ({ env: envState }))

const { registerSchedules } = await import(
  "../src/schedule/handlers/register-schedules"
)

type Upsert = [
  string,
  { pattern?: string },
  { name: string; data: { type: string; data: unknown } },
]

const schedulerOf = (name: string): Upsert => {
  const found = (mockUpsertJobScheduler.mock.calls as never as Upsert[]).find(
    (call) => call[0] === name,
  )
  if (!found) {
    throw new Error(`scheduler ${name} is not registered`)
  }
  return found
}

const DAILY_AT_FIXED_TIME = /^\d{1,2} \d{1,2} \* \* \*$/
const EVERY_N_MINUTES = /^\*\/\d+ \* \* \* \*$/

describe("temporary-file and reply-watch sweeps are registered", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test.each([
    "recoverTemporaryFiles",
    "purgeTemporaryFiles",
    "recoverStaleReplyWatches",
    "clearExpiredReplyWatchOutcomes",
  ])("%s is registered once and carries the type the schedule worker dispatches on", async (name) => {
    await registerSchedules()

    const matching = (
      mockUpsertJobScheduler.mock.calls as never as Upsert[]
    ).filter((call) => call[0] === name)
    expect(matching).toHaveLength(1)
    const [, , job] = schedulerOf(name)
    expect(job.name).toBe(name)
    expect(job.data.type).toBe(name)
  })

  test("recovery runs every few minutes and retention once a day, so a lost job is found long before its row would be deleted", async () => {
    await registerSchedules()

    expect(schedulerOf("recoverTemporaryFiles")[1].pattern).toMatch(
      EVERY_N_MINUTES,
    )
    expect(schedulerOf("purgeTemporaryFiles")[1].pattern).toMatch(
      DAILY_AT_FIXED_TIME,
    )
    expect(schedulerOf("recoverStaleReplyWatches")[1].pattern).toMatch(
      EVERY_N_MINUTES,
    )
    expect(schedulerOf("clearExpiredReplyWatchOutcomes")[1].pattern).toMatch(
      DAILY_AT_FIXED_TIME,
    )
  })
})
