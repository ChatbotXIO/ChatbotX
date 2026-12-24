import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  created: [] as { name: string; options: Record<string, unknown> }[],
  added: [] as unknown[][],
  previous: undefined as unknown,
  removed: [] as string[],
}))

vi.mock("bullmq", () => ({
  Queue: class {
    constructor(name: string, options: Record<string, unknown>) {
      state.created.push({ name, options })
    }
    getJob() {
      return Promise.resolve(state.previous)
    }
    remove(id: string) {
      state.removed.push(id)
      return Promise.resolve(1)
    }
    add(...args: unknown[]) {
      state.added.push(args)
      return Promise.resolve("job")
    }
  },
}))
vi.mock("../src/lib/connection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/connection")>()),
  isNoRedisEnv: () => false,
  getQueueConnection: () => ({}),
}))

const {
  enqueueBuildPageProfile,
  enqueuePlanDraftsStep,
  enqueuePostStudioJob,
  PAGE_PROFILE_FAILED_RETRY_MS,
  writePlanDraftsJobId,
  postStudioJobId,
} = await import("../src/queues/post-studio")

// The id and the enqueue only read the name.
const action = "someAction" as never

describe("post studio queue", () => {
  test("has its own queue and never retries a job on its own: a retry of paid work would be charged twice", () => {
    expect(state.created).toHaveLength(1)
    expect(state.created[0].name).toBe("postStudio")
    expect(state.created[0].options.defaultJobOptions).toMatchObject({
      attempts: 1,
    })
  })

  test("each claim generation of a row has its own job id, so a re-enqueue is not dropped behind the dead worker's active job", () => {
    const first = postStudioJobId({ action, jobId: "7", attempt: 0 })
    const again = postStudioJobId({ action, jobId: "7", attempt: 0 })
    const afterLostClaim = postStudioJobId({ action, jobId: "7", attempt: 1 })

    expect(again).toBe(first)
    expect(afterLostClaim).not.toBe(first)
  })

  test("enqueues the job under the id of its generation", async () => {
    await enqueuePostStudioJob({
      action,
      attempt: 2,
      jobId: "7",
      workspaceId: "w",
    })

    const [, data, options] = state.added[0]
    expect(data).toEqual({
      type: action,
      data: { jobId: "7", workspaceId: "w" },
    })
    expect(options).toEqual({
      jobId: postStudioJobId({ action, jobId: "7", attempt: 2 }),
    })
  })
})

describe("page profile build", () => {
  beforeEach(() => {
    state.added.length = 0
    state.previous = undefined
    state.removed.length = 0
  })

  test("one job per destination: the id carries no claim generation and no colon (BullMQ refuses one)", async () => {
    await enqueueBuildPageProfile({
      publishDestinationId: "d1",
      workspaceId: "w",
    })
    await enqueueBuildPageProfile({
      publishDestinationId: "d1",
      workspaceId: "w",
    })

    const ids = state.added.map(
      ([, , options]) => (options as { jobId: string }).jobId,
    )
    expect(ids).toEqual(["page-profile-d1", "page-profile-d1"])
    expect(ids[0]).not.toContain(":")
  })

  test("a temporary error is tried once more, and a failed job stays only for the short retry age as the dedupe marker", async () => {
    await enqueueBuildPageProfile({
      publishDestinationId: "d1",
      workspaceId: "w",
    })

    const [, data, options] = state.added[0]
    expect(data).toEqual({
      type: "buildPageProfile",
      data: { jobId: "d1", workspaceId: "w" },
    })
    expect(options).toMatchObject({
      attempts: 2,
      removeOnFail: { age: PAGE_PROFILE_FAILED_RETRY_MS / 1000 },
    })
  })

  test("a connect inside a transaction waits for it to commit", async () => {
    await enqueueBuildPageProfile({
      delayMs: 10_000,
      publishDestinationId: "d1",
      workspaceId: "w",
    })

    expect(state.added[0][2]).toMatchObject({ delay: 10_000 })
  })

  test("an automatic build drops a failed marker older than the retry interval, so a quiet queue never blocks it for good", async () => {
    const failedAgo = (ms: number) => ({
      finishedOn: Date.now() - ms,
      isFailed: async () => true,
    })
    state.previous = failedAgo(PAGE_PROFILE_FAILED_RETRY_MS + 1000)
    await enqueueBuildPageProfile({
      publishDestinationId: "d1",
      workspaceId: "w",
    })
    expect(state.removed).toEqual(["page-profile-d1"])
    expect(state.added).toHaveLength(1)

    state.removed.length = 0
    state.previous = failedAgo(PAGE_PROFILE_FAILED_RETRY_MS - 1000)
    await enqueueBuildPageProfile({
      publishDestinationId: "d1",
      workspaceId: "w",
    })
    expect(state.removed).toEqual([])
  })

  test.each([
    [false, 1000, false],
    [true, 1000, true],
    [false, PAGE_PROFILE_FAILED_RETRY_MS, true],
  ] as const)("completed refusal with force=%s and age=%i permits removal=%s", async (force, age, remove) => {
    state.previous = {
      finishedOn: Date.now() - age,
      isFailed: async () => false,
    }
    await enqueueBuildPageProfile({
      force,
      publishDestinationId: "d1",
      workspaceId: "w",
    })
    expect(state.removed).toEqual(remove ? ["page-profile-d1"] : [])
  })

  test("an automatic build leaves a waiting or running job alone", async () => {
    state.previous = { finishedOn: undefined, isFailed: async () => false }
    await enqueueBuildPageProfile({
      publishDestinationId: "d1",
      workspaceId: "w",
    })
    expect(state.removed).toEqual([])
  })

  test("a rebuild drops a failed marker first, and leaves a waiting or running job alone", async () => {
    // A failure of a moment ago: only `force` drops it.
    state.previous = { finishedOn: Date.now(), isFailed: async () => true }
    await enqueueBuildPageProfile({
      force: true,
      publishDestinationId: "d1",
      workspaceId: "w",
    })
    expect(state.removed).toEqual(["page-profile-d1"])

    state.removed.length = 0
    state.previous = { isFailed: async () => false }
    await enqueueBuildPageProfile({
      force: true,
      publishDestinationId: "d1",
      workspaceId: "w",
    })
    expect(state.removed).toEqual([])
  })
})

describe("plan drafts steps", () => {
  test("a step has the id of what it follows, with no colon, and a delay only when asked", async () => {
    state.added.length = 0

    await enqueuePlanDraftsStep({
      after: { attempt: 2, itemId: "9", kind: "item" },
      createdVia: "api",
      delayMs: 15_000,
      planId: "7",
      waits: 1,
      workspaceId: "ws",
    })
    await enqueuePlanDraftsStep({
      after: { generation: 5, kind: "start" },
      createdVia: "ui",
      planId: "7",
      workspaceId: "ws",
    })

    const [wait, start] = state.added
    expect(wait[2]).toEqual({
      delay: 15_000,
      jobId: writePlanDraftsJobId("7", {
        attempt: 2,
        itemId: "9",
        kind: "item",
      }),
    })
    expect(wait[1]).toEqual({
      data: { createdVia: "api", jobId: "7", waits: 1, workspaceId: "ws" },
      type: "writePlanDrafts",
    })
    expect(start[2]).toEqual({
      jobId: "post-studio-writePlanDrafts-7-start-5",
    })
    expect(start[1]).toEqual({
      data: { createdVia: "ui", jobId: "7", workspaceId: "ws" },
      type: "writePlanDrafts",
    })
    expect(String((wait[2] as { jobId: string }).jobId)).not.toContain(":")
  })

  test("each step of a plan has an id of its own, and the same step is the same id", () => {
    const ids = [
      writePlanDraftsJobId("7", { generation: 1, kind: "start" }),
      writePlanDraftsJobId("7", { generation: 2, kind: "start" }),
      writePlanDraftsJobId("7", { attempt: 1, itemId: "a", kind: "item" }),
      writePlanDraftsJobId("7", { attempt: 2, itemId: "a", kind: "item" }),
      writePlanDraftsJobId("7", { attempt: 1, itemId: "b", kind: "item" }),
    ]

    expect(new Set(ids).size).toBe(ids.length)
    expect(
      writePlanDraftsJobId("7", { attempt: 1, itemId: "a", kind: "item" }),
    ).toBe(ids[2])
  })
})
