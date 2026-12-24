import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  addBulk: vi.fn(async () => []),
  add: vi.fn(async () => undefined),
  queueNames: [] as string[],
}))

// Mock bullmq's `Queue` so importing the real module never opens a socket.
vi.mock("bullmq", () => ({
  Queue: class {
    readonly name: string
    constructor(name: string) {
      this.name = name
      mocks.queueNames.push(name)
    }
    addBulk = mocks.addBulk
    add = mocks.add
  },
}))

vi.mock("../src/lib/connection", () => ({
  defaultJobOptions: {},
  fakeQueue: { addBulk: vi.fn() },
  getQueueConnection: () => ({}),
  isNoRedisEnv: () => false,
}))

const {
  BUSY_DRAIN_INTERVAL_MS,
  enqueueWebhookBusyDrain,
  enqueueWebhookDeliveries,
  enqueueWebhookDrain,
  enqueueWebhookResume,
} = await import("../src/queues/webhook-delivery")

const BUSY_JOB_ID = /^webhook-busy-w1-\d+$/
const NOW = new Date("2026-01-01T00:00:00.000Z")
const SLACK_MS = 1000
const row = {
  id: "7",
  createdAt: NOW,
  webhookId: "w1",
  workspaceId: "ws1",
}

type AddedJob = {
  name: string
  data: { type: string }
  opts: { jobId: string; delay?: number }
}

const enqueuedOpts = async (
  extra: Partial<Parameters<typeof enqueueWebhookDeliveries>[0][number]>,
): Promise<AddedJob["opts"]> => {
  mocks.addBulk.mockClear()
  await enqueueWebhookDeliveries([{ ...row, ...extra }])
  return addedJobs()[0].opts
}

const addedJobs = (): AddedJob[] => {
  const [[jobs]] = mocks.addBulk.mock.calls as unknown as [[AddedJob[]]]
  return jobs
}

describe("enqueueWebhookDeliveries job ids and delay", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test("deliveries have their own queue, not `low`", () => {
    expect(mocks.queueNames).toEqual(["webhookDelivery"])
  })

  test("a delivery is a deliver job on it: one attempt, cleaned up, no priority", async () => {
    mocks.addBulk.mockClear()
    await enqueueWebhookDeliveries([row])

    const [job] = addedJobs()
    expect(job.name).toBe("deliver")
    expect(job.data.type).toBe("deliver")
    expect(job.opts).toEqual({
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: true,
      jobId: "webhook-delivery-7-0",
    })
    expect(job.opts).not.toHaveProperty("priority")
  })

  test("a fresh row gets an id with its attempt count (0) and no delay", async () => {
    expect((await enqueuedOpts({})).jobId).toBe("webhook-delivery-7-0")
    expect((await enqueuedOpts({ attemptCount: 2 })).jobId).toBe(
      "webhook-delivery-7-2",
    )
  })

  test("a delayed wake-up carries runAt in its id and waits until then plus the slack", async () => {
    const runAt = new Date(NOW.getTime() + 30_000)

    const opts = await enqueuedOpts({ attemptCount: 1, runAt })

    expect(opts.jobId).toBe(`webhook-delivery-7-1-${runAt.getTime()}`)
    expect(opts.delay).toBe(30_000 + SLACK_MS)
  })

  test("a runAt in the past waits only the slack", async () => {
    const opts = await enqueuedOpts({
      runAt: new Date(NOW.getTime() - 5000),
    })

    expect(opts.delay).toBe(SLACK_MS)
  })

  test("an early-wake re-enqueue gets an id different from the running delayed job", async () => {
    const runAt = new Date(NOW.getTime() + 3000)

    const delayed = await enqueuedOpts({ runAt })
    const rewake = await enqueuedOpts({ isRewake: true, runAt })

    expect(rewake.jobId).not.toBe(delayed.jobId)
    expect(rewake.delay).toBe(delayed.delay)
  })

  test("only a rewake job carries the rewake flag in its data", async () => {
    const dataOf = async (isRewake?: boolean) => {
      mocks.addBulk.mockClear()
      await enqueueWebhookDeliveries([{ ...row, isRewake }])
      const [[jobs]] = mocks.addBulk.mock.calls as unknown as [
        [{ data: { data: { isRewake?: boolean } } }[]],
      ]
      return jobs[0].data.data
    }

    expect((await dataOf(true)).isRewake).toBe(true)
    expect(await dataOf()).not.toHaveProperty("isRewake")
  })
})

type AddCall = [
  string,
  { type: string; data: Record<string, unknown> },
  { jobId: string; delay?: number; attempts: number },
]

const lastAdd = (): AddCall => {
  const calls = mocks.add.mock.calls as unknown as AddCall[]
  const call = calls.at(-1)
  if (!call) {
    throw new Error("nothing was added")
  }
  return call
}

describe("push-back, resume and drain jobs", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    mocks.add.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test("the busy drain is one deduplicated job per webhook and interval, delayed to the next boundary", async () => {
    const input = { webhookId: "w1", workspaceId: "ws1" }
    const now =
      Math.floor(NOW.getTime() / BUSY_DRAIN_INTERVAL_MS) *
        BUSY_DRAIN_INTERVAL_MS +
      120

    await enqueueWebhookBusyDrain(input, now)
    const first = lastAdd()
    await enqueueWebhookBusyDrain(input, now + 100)
    const sameInterval = lastAdd()

    expect(first[0]).toBe("busyDrain")
    expect(first[1].data).toMatchObject(input)
    expect(first[2].delay).toBe(BUSY_DRAIN_INTERVAL_MS - 120)
    expect(sameInterval[2].jobId).toBe(first[2].jobId)
    expect(first[2].jobId).toMatch(BUSY_JOB_ID)
  })

  test("the running drain re-arms under the next interval's id, and other webhooks have their own", async () => {
    const input = { webhookId: "w1", workspaceId: "ws1" }
    const now =
      Math.floor(NOW.getTime() / BUSY_DRAIN_INTERVAL_MS) *
      BUSY_DRAIN_INTERVAL_MS

    await enqueueWebhookBusyDrain(input, now + 10)
    const first = lastAdd()[2].jobId
    await enqueueWebhookBusyDrain(input, now + BUSY_DRAIN_INTERVAL_MS + 10)
    const next = lastAdd()[2].jobId
    await enqueueWebhookBusyDrain({ ...input, webhookId: "w2" }, now + 10)

    expect(next).not.toBe(first)
    expect(lastAdd()[2].jobId).not.toBe(first)
  })

  test("a drain that ran early re-arms after its own bucket, not into its own id", async () => {
    const input = { webhookId: "w1", workspaceId: "ws1" }
    const now =
      Math.floor(NOW.getTime() / BUSY_DRAIN_INTERVAL_MS) *
      BUSY_DRAIN_INTERVAL_MS
    const ownBucket = now / BUSY_DRAIN_INTERVAL_MS + 5

    await enqueueWebhookBusyDrain(input, now + 10, ownBucket)

    const [, data, opts] = lastAdd()
    expect(opts.jobId).toBe(`webhook-busy-w1-${ownBucket + 1}`)
    expect(data.data).toMatchObject({ bucket: ownBucket + 1 })
  })

  test("a rewake of a resume has its own id, so it is not deduped by the running job", async () => {
    const pausedUntil = new Date(NOW.getTime() + 600_000)
    const resume = { pausedUntil, webhookId: "w1", workspaceId: "ws1" }

    await enqueueWebhookResume(resume)
    const first = lastAdd()
    await enqueueWebhookResume({ ...resume, isRewake: true, delayMs: 6000 })
    const rewake = lastAdd()

    expect(rewake[2].jobId).toBe(`${first[2].jobId}-rewake`)
    expect(rewake[2].delay).toBe(6000)
    expect(rewake[1].data).toMatchObject({ isRewake: true })
    expect(first[1].data).not.toHaveProperty("isRewake")
  })

  test("one resume job per webhook and pause, delayed until the pause ends plus the slack", async () => {
    const pausedUntil = new Date(NOW.getTime() + 600_000)

    await enqueueWebhookResume({
      pausedUntil,
      webhookId: "w1",
      workspaceId: "ws1",
    })

    const [name, data, opts] = lastAdd()
    expect(name).toBe("resume")
    expect(data.data).toEqual({
      pausedUntil: pausedUntil.toISOString(),
      webhookId: "w1",
      workspaceId: "ws1",
    })
    expect(opts.jobId).toBe(`webhook-resume-w1-${pausedUntil.getTime()}`)
    expect(opts.delay).toBe(600_000 + SLACK_MS)
  })

  test("a later pause of the same webhook gets its own resume job id", async () => {
    await enqueueWebhookResume({
      pausedUntil: new Date(NOW.getTime() + 600_000),
      webhookId: "w1",
      workspaceId: "ws1",
    })
    const first = lastAdd()[2].jobId
    await enqueueWebhookResume({
      pausedUntil: new Date(NOW.getTime() + 1_200_000),
      webhookId: "w1",
      workspaceId: "ws1",
    })

    expect(lastAdd()[2].jobId).not.toBe(first)
  })

  test("a drain step is deduped by its position and waits the gap", async () => {
    const after = { createdAt: NOW.toISOString(), id: "42" }

    await enqueueWebhookDrain(
      { after, webhookId: "w1", workspaceId: "ws1" },
      2000,
    )

    const [name, data, opts] = lastAdd()
    expect(name).toBe("drain")
    expect(data.data).toMatchObject({ after })
    expect(opts).toMatchObject({ jobId: "webhook-drain-w1-42", delay: 2000 })
  })
})
