import { beforeEach, describe, expect, test, vi } from "vitest"

const chatQueueAddBulk = vi.hoisted(() => vi.fn(async () => []))
const chatQueueRemove = vi.hoisted(() => vi.fn(async () => 0))
const warn = vi.hoisted(() => vi.fn())

vi.mock("../src/lib/logger", () => ({ logger: { warn } }))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return {
    ...actual,
    chatQueue: { addBulk: chatQueueAddBulk, remove: chatQueueRemove },
  }
})

const { MIN_TYPING_VISIBLE_MS } = await import("@chatbotx.io/sdk")
const { TYPING_STEP_MAX_SECONDS } = await import("@chatbotx.io/flow-config")
const { BROADCAST_SEND_PRIORITY } = await import("@chatbotx.io/worker-config")
const { cancelTypingRefreshes, planTypingRefreshes, scheduleTypingRefreshes } =
  await import("../src/chat/typing-indicator-schedule")

const whatsapp = { kind: "expiresAfter", visibleForMs: 25_000 } as const
const telegram = { kind: "expiresAfter", visibleForMs: 5000 } as const
const messenger = { kind: "expiresAfter", visibleForMs: 20_000 } as const

describe("planTypingRefreshes", () => {
  test("refreshes a 25 s indicator once before it lapses", () => {
    expect(
      planTypingRefreshes({
        lifetime: whatsapp,
        shownAt: 3000,
        deadline: 47_000,
      }),
    ).toEqual([23_000])
  })

  test("does not refresh when the indicator outlasts the wait", () => {
    expect(
      planTypingRefreshes({
        lifetime: whatsapp,
        shownAt: 0,
        deadline: 10_000,
      }),
    ).toEqual([])
  })

  test("refreshes a 5 s indicator every 4 s", () => {
    expect(
      planTypingRefreshes({
        lifetime: telegram,
        shownAt: 0,
        deadline: 12_000,
      }),
    ).toEqual([4000, 8000])
  })

  test("refreshes a 20 s indicator every 16 s", () => {
    expect(
      planTypingRefreshes({
        lifetime: messenger,
        shownAt: 0,
        deadline: 60_000,
      }),
    ).toEqual([16_000, 32_000, 48_000])
  })

  test("never refreshes a channel that hides the indicator itself", () => {
    expect(
      planTypingRefreshes({
        lifetime: { kind: "requestedDuration" },
        shownAt: 0,
        deadline: 60_000,
      }),
    ).toEqual([])
  })

  test("returns nothing when the deadline has already passed", () => {
    expect(
      planTypingRefreshes({
        lifetime: telegram,
        shownAt: 12_000,
        deadline: 12_000,
      }),
    ).toEqual([])
  })
})

const data = {
  conversation: { id: "conv-1" },
  contactInbox: { id: "ci-1" },
} as unknown as Parameters<typeof scheduleTypingRefreshes>[0]["data"]

beforeEach(() => {
  chatQueueAddBulk.mockClear()
})

describe("scheduleTypingRefreshes", () => {
  test("enqueues nothing when no refresh is planned", async () => {
    await scheduleTypingRefreshes({
      runAts: [],
      now: 1000,
      data,
      deadline: 60_000,
      jobKey: "key",
    })

    expect(chatQueueAddBulk).not.toHaveBeenCalled()
  })

  test("enqueues one delayed single-attempt sendTyping job per refresh", async () => {
    await scheduleTypingRefreshes({
      runAts: [5000, 9000],
      now: 1000,
      data,
      deadline: 60_000,
      jobKey: "key",
    })

    expect(chatQueueAddBulk).toHaveBeenCalledTimes(1)
    expect(chatQueueAddBulk).toHaveBeenCalledWith([
      {
        name: "sendTyping",
        data: {
          type: "sendTyping",
          data: { ...data, typing: true, expiresAt: 60_000 },
        },
        opts: {
          delay: 4000,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: true,
          jobId: "flow-typing-key-0",
        },
      },
      {
        name: "sendTyping",
        data: {
          type: "sendTyping",
          data: { ...data, typing: true, expiresAt: 60_000 },
        },
        opts: {
          delay: 8000,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: true,
          jobId: "flow-typing-key-1",
        },
      },
    ])
  })

  test("clamps a refresh time in the past to no delay", async () => {
    await scheduleTypingRefreshes({
      runAts: [500],
      now: 1000,
      data,
      deadline: 60_000,
      jobKey: undefined,
    })

    const [jobs] = chatQueueAddBulk.mock.calls[0] as unknown as [
      Array<{ opts: { delay: number } }>,
    ]
    expect(jobs[0]?.opts.delay).toBe(0)
  })

  test("keeps broadcast sends in the broadcast priority tier", async () => {
    await scheduleTypingRefreshes({
      runAts: [5000],
      now: 1000,
      data: {
        ...data,
        metadata: {
          type: "broadcast",
          broadcastId: "b-1",
          contactInboxId: "ci-1",
        },
      },
      deadline: 60_000,
      jobKey: "key",
    })

    const [jobs] = chatQueueAddBulk.mock.calls[0] as unknown as [
      Array<{ opts: { priority: number } }>,
    ]
    expect(jobs[0]?.opts.priority).toBe(BROADCAST_SEND_PRIORITY)
  })

  test("sets no jobId without a jobKey", async () => {
    await scheduleTypingRefreshes({
      runAts: [5000],
      now: 1000,
      data,
      deadline: 60_000,
      jobKey: undefined,
    })

    const [jobs] = chatQueueAddBulk.mock.calls[0] as unknown as [
      Array<{ opts: object }>,
    ]
    expect(jobs[0]?.opts).not.toHaveProperty("jobId")
  })
})

describe("cancelTypingRefreshes", () => {
  beforeEach(() => {
    chatQueueRemove.mockClear()
    warn.mockClear()
  })

  test("removes as many ids as the shortest allowed indicator can plan in 60 s", async () => {
    const mostRefreshes = planTypingRefreshes({
      lifetime: { kind: "expiresAfter", visibleForMs: MIN_TYPING_VISIBLE_MS },
      shownAt: 0,
      deadline: TYPING_STEP_MAX_SECONDS * 1000,
    }).length

    await cancelTypingRefreshes("key")

    const ids = chatQueueRemove.mock.calls.map(([id]) => id)
    expect(ids).toEqual(
      Array.from({ length: mostRefreshes }, (_, i) => `flow-typing-key-${i}`),
    )
  })

  test("never throws when the queue fails; it logs a warning", async () => {
    const err = new Error("redis down")
    chatQueueRemove.mockRejectedValueOnce(err)

    await expect(cancelTypingRefreshes("key")).resolves.toBeUndefined()

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err }),
      expect.any(String),
    )
  })
})
