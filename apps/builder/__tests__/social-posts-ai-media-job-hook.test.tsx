// @vitest-environment jsdom

import { AI_MEDIA_JOB_REPLAY_WINDOW_MS } from "@chatbotx.io/database/partials"
import { ORPCError } from "@orpc/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  cancel: vi.fn(),
  create: vi.fn(),
  job: vi.fn(),
  /** Every handler a hook registered: each hook of the screen listens, not only the last. */
  registered: [] as Record<string, (event: unknown) => void>[],
  handlers: {
    aiMediaJobChanged: (event: unknown) => {
      for (const registered of h.registered) {
        registered.aiMediaJobChanged?.(event)
      }
    },
  } as Record<string, (event: unknown) => void>,
  toastError: vi.fn(),
  toastInfo: vi.fn(),
}))

const mutation = (run: (input: unknown) => unknown) => ({
  mutationOptions: (options: Record<string, unknown>) => ({
    ...options,
    mutationFn: (input: unknown) => run(input),
  }),
})

const keepJob = vi.hoisted(() => vi.fn())
vi.mock("../src/features/social-posts-ai/hooks/use-ai-studio-update", () => ({
  useAiStudioUpdate: () => ({ mutate: keepJob }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAiAPIs: {
      privateCancelMediaAPI: mutation((input) => h.cancel(input)),
      privateCreateMediaAPI: mutation((input) => h.create(input)),
      privateGetMediaAPI: {
        key: () => ["media"],
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => h.job(input),
          queryKey: ["media", input],
        }),
      },
    },
  },
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: (
    handlers: Record<string, (event: unknown) => void>,
  ) => {
    h.registered.push(handlers)
  },
}))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: h.toastError, info: h.toastInfo }),
}))

const { useAiMediaJob } = await import(
  "../src/features/social-posts-ai/hooks/use-ai-media-job"
)
const { useMediaCreation } = await import(
  "../src/features/social-posts-ai/hooks/use-media-creation"
)
const { moveMediaJobs, readMediaJob, rememberMediaJob } = await import(
  "../src/features/social-posts-ai/lib/media-job-memory"
)

const W = "ws-1"
const RUNNING = {
  errorCode: null,
  id: "job-1",
  kind: "image",
  progress: { done: 0, total: 1 },
  resultFileIds: [],
  resultFiles: [],
  status: "running",
}

let container: HTMLDivElement
let root: Root

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const mountNode = async (node: React.ReactNode) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          {node}
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
}
const remount = async () => {
  await act(() => root.unmount())
  root = createRoot(container)
}

beforeEach(() => {
  h.registered.length = 0
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe("useAiMediaJob", () => {
  const Probe = () => {
    useAiMediaJob("ws-1", "job-1")
    return null
  }

  beforeEach(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.job.mockResolvedValue({ id: "job-1", status: "running" })
    await mountNode(<Probe />)
    await act(() => vi.advanceTimersByTimeAsync(0))
  })

  test("a running job is not polled: a minute passes with no second read", async () => {
    expect(h.job).toHaveBeenCalledTimes(1)

    await act(() => vi.advanceTimersByTimeAsync(60_000))

    expect(h.job).toHaveBeenCalledTimes(1)
  })

  test("the job's own event reads it again, another job's does not", async () => {
    await act(() => {
      h.handlers.aiMediaJobChanged?.({ data: { jobId: "other" } })
    })
    expect(h.job).toHaveBeenCalledTimes(1)

    await act(() => {
      h.handlers.aiMediaJobChanged?.({ data: { jobId: "job-1" } })
    })
    expect(h.job).toHaveBeenCalledTimes(2)
  })
})

describe("useMediaCreation: job memory, failures and retries", () => {
  type Creation = ReturnType<typeof useMediaCreation>
  const creation: { current: Creation | null } = { current: null }
  const request = {
    aspect: "1:1" as const,
    kind: "image" as const,
    text: "Salt coffee is here",
  }
  const Creator = ({ scope = "post-1" }: { scope?: string }) => {
    creation.current = useMediaCreation({
      kind: "image",
      onReady: () => undefined,
      scope,
      workspaceId: W,
    })
    return null
  }
  const mountCreator = (scope?: string) => mountNode(<Creator scope={scope} />)
  /** The seller's press: starts the job with this request. */
  const press = async (asked: Parameters<Creation["start"]>[0] = request) => {
    await act(() => creation.current?.start(asked))
    await flush()
  }
  const keyOfCall = (call: number) =>
    h.create.mock.calls[call]?.[0].idempotencyKey

  beforeEach(() => {
    sessionStorage.clear()
    creation.current = null
    keepJob.mockReset()
    keepJob.mockImplementation((_, callbacks) => callbacks.onSuccess())
    h.create.mockResolvedValue({ id: "job-1" })
    h.cancel.mockResolvedValue({})
    h.job.mockResolvedValue(RUNNING)
  })

  test("a screen that closes while the request is in flight sends the same key again when it opens", async () => {
    h.create.mockReturnValue(new Promise(() => undefined))
    await mountCreator()
    await press()
    const firstKey = keyOfCall(0)
    await remount()
    h.create.mockResolvedValue({ id: "job-1" })

    await mountCreator()

    expect(h.create).toHaveBeenCalledTimes(2)
    expect(keyOfCall(1)).toBe(firstKey)
    expect(h.create.mock.calls[1]?.[0]).toMatchObject(request)
  })

  test("a request that was stored long ago is not sent again behind the seller's back", async () => {
    rememberMediaJob(W, "post-1", "image", {
      context: "",
      idempotencyKey: "old-key",
      jobId: null,
      request,
      startedAt: Date.now() - 10 * 60_000,
    })

    await mountCreator()

    expect(h.create).not.toHaveBeenCalled()
    expect(readMediaJob(W, "post-1", "image")).toBeNull()
  })

  test("a request is sent again only while the server still replays it, with a margin", async () => {
    const stored = (ageMs: number) =>
      rememberMediaJob(W, "post-1", "image", {
        context: "",
        idempotencyKey: "edge-key",
        jobId: null,
        request,
        startedAt: Date.now() - ageMs,
      })

    stored(AI_MEDIA_JOB_REPLAY_WINDOW_MS - 45_000)
    await mountCreator()
    expect(h.create).toHaveBeenCalledTimes(1)

    await remount()
    h.create.mockClear()
    stored(AI_MEDIA_JOB_REPLAY_WINDOW_MS - 5000)
    await mountCreator()
    expect(h.create).not.toHaveBeenCalled()
  })

  test("a post saved while the request was in flight gets the job id in its new place, with no orphan left behind", async () => {
    let answer: (value: { id: string }) => void = () => undefined
    h.create.mockReturnValue(
      new Promise<{ id: string }>((resolve) => {
        answer = resolve
      }),
    )
    await mountCreator("guided-x")
    await press()

    moveMediaJobs(W, "guided-x", "post-7")
    await act(async () => {
      answer({ id: "job-1" })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await flush()

    expect(readMediaJob(W, "post-7", "image")?.jobId).toBe("job-1")
    expect(readMediaJob(W, "guided-x", "image")).toBeNull()
  })

  test("a request refused after a save moved it is forgotten in its new place: it is not sent again when the post opens", async () => {
    let refuse: (error: Error) => void = () => undefined
    h.create.mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject
      }),
    )
    await mountCreator("guided-x")
    await press()

    moveMediaJobs(W, "guided-x", "post-7")
    await act(async () => {
      refuse(new ORPCError("CONFLICT", { status: 409 }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await flush()

    expect(readMediaJob(W, "post-7", "image")).toBeNull()
    await remount()
    h.create.mockClear()
    await mountCreator("post-7")
    expect(h.create).not.toHaveBeenCalled()
  })

  test("Try again after a lost answer sends the same key, so a job the first request made is replayed and not paid twice", async () => {
    h.create.mockRejectedValueOnce(new Error("network down"))
    await mountCreator()
    await press()
    const key = keyOfCall(0)
    expect(creation.current?.phase).toBe("failed")
    h.create.mockResolvedValue({ id: "job-1" })

    await press()

    expect(h.create).toHaveBeenCalledTimes(2)
    expect(keyOfCall(1)).toBe(key)
    expect(readMediaJob(W, "post-1", "image")?.jobId).toBe("job-1")
  })

  test("after a lost answer, a request the seller changed is a new one: it starts fresh with a key of its own", async () => {
    h.create.mockRejectedValueOnce(new Error("network down"))
    await mountCreator()
    await press()
    const lostKey = keyOfCall(0)
    h.create.mockResolvedValue({ id: "job-2" })
    const changed = { ...request, text: "Another sentence" }

    await press(changed)

    expect(h.create).toHaveBeenCalledTimes(2)
    expect(keyOfCall(1)).not.toBe(lostKey)
    expect(h.create.mock.calls[1]?.[0]).toMatchObject(changed)
    expect(readMediaJob(W, "post-1", "image")).toMatchObject({
      idempotencyKey: keyOfCall(1),
      jobId: "job-2",
      request: changed,
    })
  })

  test("Try again after a refusal (4xx) is a new press with a new key", async () => {
    h.create.mockRejectedValueOnce(new ORPCError("CONFLICT", { status: 409 }))
    await mountCreator()
    await press()
    const key = keyOfCall(0)
    h.create.mockResolvedValue({ id: "job-2" })

    await press()

    expect(keyOfCall(1)).not.toBe(key)
  })

  test("a request that may have reached the server (no answer) stays remembered with its key, so opening the screen again sends it for free", async () => {
    h.create.mockRejectedValueOnce(new Error("network down"))
    await mountCreator()
    await press()
    const key = keyOfCall(0)

    expect(readMediaJob(W, "post-1", "image")?.idempotencyKey).toBe(key)
    expect(creation.current?.phase).toBe("failed")

    await remount()
    h.create.mockClear()
    h.create.mockResolvedValue({ id: "job-1" })
    await mountCreator()

    expect(h.create).toHaveBeenCalledTimes(1)
    expect(keyOfCall(0)).toBe(key)
  })

  test("the job id is stored from the answer to the request that was sent", async () => {
    await mountCreator()
    await press()

    expect(readMediaJob(W, "post-1", "image")).toMatchObject({
      idempotencyKey: keyOfCall(0),
      jobId: "job-1",
    })
  })

  test("a job that is gone (404) is forgotten and nothing is shown", async () => {
    rememberMediaJob(W, "post-1", "image", {
      context: "",
      idempotencyKey: "k",
      jobId: "gone",
      request,
      startedAt: Date.now(),
    })
    h.job.mockRejectedValue(new ORPCError("NOT_FOUND", { status: 404 }))

    await mountCreator()
    await flush()

    expect(readMediaJob(W, "post-1", "image")).toBeNull()
    expect(creation.current?.phase).toBe("idle")
  })

  test("a read that fails says so and starting again reads the same job, it does not start a new one", async () => {
    rememberMediaJob(W, "post-1", "image", {
      context: "",
      idempotencyKey: "k",
      jobId: "job-1",
      request,
      startedAt: Date.now(),
    })
    h.job.mockRejectedValueOnce(
      new ORPCError("INTERNAL_SERVER_ERROR", { status: 500 }),
    )

    await mountCreator()
    await flush()
    expect(creation.current?.errorCode).toBe("readFailed")

    await press()

    expect(h.job).toHaveBeenCalledTimes(2)
    expect(h.create).not.toHaveBeenCalled()
  })

  test("a stop that fails says so and the job keeps running", async () => {
    h.cancel.mockRejectedValue(new Error("network"))
    await mountCreator()
    await press()

    await act(() => creation.current?.cancel())
    await flush()

    expect(h.toastError).toHaveBeenCalled()
    expect(creation.current?.phase).toBe("working")
  })
})

describe("useMediaCreation: the saved draft keeps the job's id on the server", () => {
  type Creation = ReturnType<typeof useMediaCreation>
  const creation: { current: Creation | null } = { current: null }
  const Creator = ({
    initialJobId,
    postId,
  }: {
    initialJobId?: string
    postId: string | null
  }) => {
    creation.current = useMediaCreation({
      initialJobId,
      kind: "image",
      onReady: () => undefined,
      postId,
      scope: "post-1",
      workspaceId: W,
    })
    return null
  }
  const mountCreator = (props: Parameters<typeof Creator>[0]) =>
    mountNode(<Creator {...props} />)

  beforeEach(() => {
    sessionStorage.clear()
    creation.current = null
    h.create.mockResolvedValue({ id: "job-1" })
    h.job.mockResolvedValue(RUNNING)
  })

  test("a job pressed on a saved draft is stored, so another device can follow it", async () => {
    await mountCreator({ postId: "p1" })

    await act(() =>
      creation.current?.start({
        aspect: "1:1",
        kind: "image",
        text: "Salt coffee",
      }),
    )
    await flush()

    expect(keepJob).toHaveBeenCalledWith(
      { id: "p1", mediaJobId: "job-1", workspaceId: W },
      expect.anything(),
    )
  })

  test("a job another device stored is followed, and forgotten on the server once it is ready", async () => {
    h.job.mockResolvedValue({
      ...RUNNING,
      resultFiles: [
        { id: "f1", mimeType: "image/png", name: "a.png", url: "u" },
      ],
      status: "ready",
    })

    await mountCreator({ initialJobId: "job-1", postId: "p1" })

    // The id removed is the one this tab saw: a newer job of another tab stays.
    expect(keepJob).toHaveBeenCalledWith(
      {
        expectJobIds: { mediaJobId: "job-1" },
        id: "p1",
        mediaJobId: null,
        workspaceId: W,
      },
      expect.anything(),
    )
  })

  test("a newer job on the server wins over an older one this tab remembers", async () => {
    rememberMediaJob(W, "post-1", "image", {
      context: "",
      idempotencyKey: "old-key",
      jobId: "job-old",
      request: { aspect: "1:1", kind: "image", text: "a" },
      startedAt: Date.now(),
    })

    await mountCreator({ initialJobId: "job-new", postId: "p1" })

    expect(h.job).toHaveBeenCalledWith(
      expect.objectContaining({ id: "job-new" }),
    )
    expect(h.job).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: "job-old" }),
    )
    expect(readMediaJob(W, "post-1", "image")).toBeNull()
    expect(keepJob).not.toHaveBeenCalledWith(
      expect.objectContaining({ mediaJobId: "job-old" }),
      expect.anything(),
    )
  })

  test("a failed clear is not taken as stored, and is not retried in a loop", async () => {
    // The first write (the id) lands; the second (the clear) fails.
    keepJob.mockImplementationOnce((_, callbacks) => callbacks.onSuccess())
    keepJob.mockImplementation((_, callbacks) => callbacks.onError())
    await mountCreator({ postId: "p1" })
    await act(() =>
      creation.current?.start({ aspect: "1:1", kind: "image", text: "a" }),
    )
    await flush()

    h.job.mockResolvedValue({ ...RUNNING, status: "canceled" })
    await act(() => creation.current?.reread())
    await flush()
    await flush()

    expect(keepJob).toHaveBeenCalledTimes(2)
    expect(keepJob).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expectJobIds: { mediaJobId: "job-1" },
        mediaJobId: null,
      }),
      expect.anything(),
    )
  })

  test("nothing is stored while the post is not saved", async () => {
    await mountCreator({ postId: null })

    await act(() =>
      creation.current?.start({
        aspect: "1:1",
        kind: "image",
        text: "Salt coffee",
      }),
    )
    await flush()

    expect(keepJob).not.toHaveBeenCalled()
  })
})
