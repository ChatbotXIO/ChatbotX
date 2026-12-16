import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const PNG_DATA_URL = /^data:image\/png;base64,/

const state = vi.hoisted(() => {
  class FakeVideoProviderError extends Error {
    readonly code: string
    constructor(code: string, message: string) {
      super(message)
      this.code = code
    }
  }
  return {
    FakeVideoProviderError,
    attachToDraft: vi.fn(),
    claim: vi.fn(),
    createFile: vi.fn(),
    deleteObject: vi.fn(),
    deleteUnusedFiles: vi.fn(),
    enqueuePoll: vi.fn(),
    fail: vi.fn(),
    finish: vi.fn(),
    findFiles: vi.fn(),
    getObject: vi.fn(),
    headObject: vi.fn(),
    isUnsafe: vi.fn(),
    importer: vi.fn(),
    cancel: vi.fn(),
    canceledTaskId: vi.fn(),
    poll: vi.fn(),
    resolveProvider: vi.fn(),
    renewLease: vi.fn(),
    resume: vi.fn(),
    setProgress: vi.fn(),
    submit: vi.fn(),
  }
})

vi.mock("@chatbotx.io/ai/server", () => ({
  VideoProviderError: state.FakeVideoProviderError,
  resolveVideoProvider: state.resolveProvider,
}))
vi.mock("@chatbotx.io/business", async () => {
  const actual = await vi.importActual<typeof import("@chatbotx.io/business")>(
    "@chatbotx.io/business",
  )
  return {
    ...actual,
    aiMediaJobService: {
      canceledProviderTaskId: state.canceledTaskId,
      claim: state.claim,
      deleteUnusedFiles: state.deleteUnusedFiles,
      fail: state.fail,
      finish: state.finish,
      renewLease: state.renewLease,
      resume: state.resume,
      setProgress: state.setProgress,
    },
    attachFinishedMediaToDraft: state.attachToDraft,
    mediaLibraryService: {
      createFile: state.createFile,
      findFiles: state.findFiles,
    },
    registeredMediaUrlImporter: () => state.importer,
  }
})
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    deleteObject: state.deleteObject,
    // The stored object (`getObject` holds its bytes): its size, then a stream of it.
    headObject: state.headObject,
    getObjectStream: async () => ({
      stream: Readable.from([await state.getObject()]),
    }),
  },
}))
vi.mock("@chatbotx.io/business/net/ssrf-guard", () => ({
  isSsrfUnsafeUrl: state.isUnsafe,
}))
vi.mock("@chatbotx.io/worker-config", async () => ({
  ...(await vi.importActual<typeof import("@chatbotx.io/worker-config")>(
    "@chatbotx.io/worker-config",
  )),
  enqueuePollAiVideo: state.enqueuePoll,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

const { generateAiVideoHandler, pollAiVideoHandler } = await import(
  "../src/post-studio/handlers/generate-ai-video"
)
const { MediaImportRefusedError } = await import("@chatbotx.io/business")

const LIBRARY_PATH = /^public\/space\/ws-1\/media-library\//
const NOW = new Date("2026-12-05T10:00:00.000Z")
const ref = { jobId: "job-1", workspaceId: "ws-1" }

const jobOf = (overrides: Record<string, unknown> = {}) => ({
  id: "job-1",
  input: {
    aspect: "9:16",
    audio: true,
    model: "dreamina-seedance-2-0-260128",
    prompt: "Steam rises.",
    resolution: "720p",
    seconds: 5,
    startMediaFileId: null,
    watermark: false,
  },
  progress: { done: 0, total: 1 },
  providerTaskId: null,
  queuedAt: NOW,
  resultFileIds: [],
  status: "running",
  workspaceId: "ws-1",
  ...overrides,
})

const callOrder = (...mocks: { mock: { invocationCallOrder: number[] } }[]) =>
  mocks.map((mock) => mock.mock.invocationCallOrder[0])

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  state.claim.mockResolvedValue({ attempt: 1, job: jobOf() })
  state.resume.mockResolvedValue({
    attempt: 1,
    job: jobOf({
      progress: {
        done: 0,
        total: 1,
        videoSubmittedAt: new Date(NOW.getTime() - 30_000).toISOString(),
      },
      providerTaskId: "task-1",
    }),
  })
  state.resolveProvider.mockResolvedValue({
    cancel: state.cancel,
    poll: state.poll,
    submit: state.submit,
  })
  state.canceledTaskId.mockResolvedValue(null)
  state.cancel.mockResolvedValue(undefined)
  state.renewLease.mockResolvedValue(true)
  state.setProgress.mockResolvedValue(true)
  state.submit.mockResolvedValue({ taskId: "task-1" })
  state.poll.mockResolvedValue({ status: "pending" })
  state.finish.mockResolvedValue(true)
})

afterEach(() => {
  vi.useRealTimers()
})

describe("generateAiVideoHandler", () => {
  test("the task id is stored before the first poll, then the next poll is queued with a delay and the row stays running", async () => {
    await generateAiVideoHandler(ref)

    expect(state.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        aspect: "9:16",
        audio: true,
        imageUrl: null,
        prompt: "Steam rises.",
        resolution: "720p",
        seconds: 5,
        watermark: false,
      }),
    )
    expect(state.setProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 1,
        providerTaskId: "task-1",
        progress: expect.objectContaining({
          videoSubmittedAt: NOW.toISOString(),
        }),
      }),
    )
    const [stored, polled] = callOrder(state.setProgress, state.poll)
    expect(stored).toBeLessThan(polled as number)
    expect(state.enqueuePoll).toHaveBeenCalledWith({
      attempt: 1,
      delayMs: 10_000,
      jobId: "job-1",
      step: 1,
      workspaceId: "ws-1",
    })
    expect(state.finish).not.toHaveBeenCalled()
    expect(state.fail).not.toHaveBeenCalled()
  })

  test("submits with the model stored on the job, not the integration's current one", async () => {
    await generateAiVideoHandler(ref)

    expect(state.resolveProvider).toHaveBeenCalledWith(
      "ws-1",
      "dreamina-seedance-2-0-260128",
    )
    expect(state.submit).toHaveBeenCalled()
  })

  test("a stored model that is no longer known fails the job instead of using another model", async () => {
    state.claim.mockResolvedValue({
      attempt: 1,
      job: jobOf({ input: { ...jobOf().input, model: "retired-model" } }),
    })

    await generateAiVideoHandler(ref)

    expect(state.submit).not.toHaveBeenCalled()
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "videoOptionUnsupported" }),
    )
  })

  test("a rerun that already has a providerTaskId only polls and never submits again", async () => {
    state.claim.mockResolvedValue({
      attempt: 2,
      job: jobOf({
        progress: {
          done: 0,
          total: 1,
          videoSubmittedAt: NOW.toISOString(),
        },
        providerTaskId: "task-1",
      }),
    })

    await generateAiVideoHandler(ref)

    expect(state.submit).not.toHaveBeenCalled()
    expect(state.poll).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1" }),
    )
  })

  test("a submit whose answer is lost is resultUnknown, nothing is polled or resubmitted", async () => {
    state.submit.mockRejectedValue(
      new state.FakeVideoProviderError("resultUnknown", "lost"),
    )

    await generateAiVideoHandler(ref)

    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "resultUnknown" }),
    )
    expect(state.setProgress).not.toHaveBeenCalled()
    expect(state.poll).not.toHaveBeenCalled()
    expect(state.enqueuePoll).not.toHaveBeenCalled()
  })

  test("a provider refusal fails the job with the adapter's code", async () => {
    state.submit.mockRejectedValue(
      new state.FakeVideoProviderError("integrationUnavailable", "401"),
    )
    await generateAiVideoHandler(ref)
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "integrationUnavailable" }),
    )
  })

  test("the stored resolution and watermark are what is submitted", async () => {
    state.claim.mockResolvedValue({
      attempt: 1,
      job: jobOf({
        input: {
          ...jobOf().input,
          resolution: "1080p",
          watermark: true,
        },
      }),
    })
    await generateAiVideoHandler(ref)
    expect(state.submit).toHaveBeenCalledWith(
      expect.objectContaining({ resolution: "1080p", watermark: true }),
    )
  })

  describe("a start picture", () => {
    const withStart = () =>
      state.claim.mockResolvedValue({
        attempt: 1,
        job: jobOf({
          input: { ...jobOf().input, startMediaFileId: "file-1" },
        }),
      })
    const file = (overrides: Record<string, unknown> = {}) => ({
      path: "public/space/ws-1/media-library/f1",
      size: 1000,
      status: "ready",
      url: "https://cdn.example.test/f1.png",
      ...overrides,
    })
    /** A PNG header (signature + IHDR) of the given size: all `image-size` reads. */
    const png = (width: number, height: number) => {
      const bytes = Buffer.alloc(33)
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes)
      bytes.writeUInt32BE(13, 8)
      bytes.write("IHDR", 12, "ascii")
      bytes.writeUInt32BE(width, 16)
      bytes.writeUInt32BE(height, 20)
      return bytes
    }

    beforeEach(() => {
      withStart()
      state.findFiles.mockResolvedValue([file()])
      state.getObject.mockResolvedValue(png(1080, 1920))
      state.headObject.mockResolvedValue({ ContentLength: 1000 })
      state.isUnsafe.mockResolvedValue(false)
    })

    test("a publicly reachable picture is sent by its address", async () => {
      await generateAiVideoHandler(ref)
      expect(state.submit).toHaveBeenCalledWith(
        expect.objectContaining({
          imageUrl: "https://cdn.example.test/f1.png",
        }),
      )
    })

    test("a picture on a private or local host is sent as a base64 data URL", async () => {
      state.isUnsafe.mockResolvedValue(true)
      const bytes = png(1080, 1920)
      state.getObject.mockResolvedValue(bytes)
      await generateAiVideoHandler(ref)
      expect(state.submit).toHaveBeenCalledWith(
        expect.objectContaining({
          imageUrl: `data:image/png;base64,${bytes.toString("base64")}`,
        }),
      )
    })

    test.each([
      ["a side under 300 px", png(200, 1920), 1000],
      ["a ratio over 2.5", png(3000, 1000), 1000],
      ["a ratio under 0.4", png(1000, 3000), 1000],
      ["a side over 6000 px", png(2000, 6001), 1000],
      ["30 MB or more", png(1080, 1920), 30 * 1024 * 1024],
      [
        "bytes that are not a picture",
        Buffer.from("not an image at all"),
        1000,
      ],
    ])("%s fails before anything is submitted", async (_name, bytes, storedSize) => {
      // The row's `size` (client-declared) stays 1000: storage's size decides.
      state.headObject.mockResolvedValue({ ContentLength: storedSize })
      state.getObject.mockResolvedValue(bytes)
      await generateAiVideoHandler(ref)
      expect(state.fail).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: "videoStartImageInvalid" }),
      )
      expect(state.submit).not.toHaveBeenCalled()
    })

    test("reference images are checked and sent like a first frame, in order", async () => {
      state.claim.mockResolvedValue({
        attempt: 1,
        job: jobOf({
          input: { ...jobOf().input, referenceMediaFileIds: ["r2", "r1"] },
        }),
      })
      state.findFiles.mockResolvedValue([
        file({ id: "r1", url: "https://cdn.example.test/r1.png" }),
        file({ id: "r2", url: "https://cdn.example.test/r2.png" }),
      ])
      await generateAiVideoHandler(ref)
      expect(state.submit).toHaveBeenCalledWith(
        expect.objectContaining({
          imageUrl: null,
          referenceImageUrls: [
            "https://cdn.example.test/r2.png",
            "https://cdn.example.test/r1.png",
          ],
        }),
      )
    })

    test("a reference image off a public host is sent as base64; a bad one fails before any submit", async () => {
      state.claim.mockResolvedValue({
        attempt: 1,
        job: jobOf({
          input: { ...jobOf().input, referenceMediaFileIds: ["r1"] },
        }),
      })
      state.findFiles.mockResolvedValue([file({ id: "r1" })])
      state.isUnsafe.mockResolvedValue(true)
      await generateAiVideoHandler(ref)
      expect(state.submit.mock.calls[0]?.[0].referenceImageUrls[0]).toMatch(
        PNG_DATA_URL,
      )

      state.submit.mockClear()
      state.getObject.mockResolvedValue(png(100, 1920))
      await generateAiVideoHandler(ref)
      expect(state.fail).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: "videoReferenceImageInvalid" }),
      )
      expect(state.submit).not.toHaveBeenCalled()
    })

    test("a reference image removed from the library fails as videoReferenceImageMissing", async () => {
      state.claim.mockResolvedValue({
        attempt: 1,
        job: jobOf({
          input: { ...jobOf().input, referenceMediaFileIds: ["r1"] },
        }),
      })
      state.findFiles.mockResolvedValue([])
      await generateAiVideoHandler(ref)
      expect(state.fail).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: "videoReferenceImageMissing" }),
      )
    })

    test("a picture imported for this job and still being converted is sent as stored", async () => {
      state.findFiles.mockResolvedValue([file({ status: "processing" })])
      await generateAiVideoHandler(ref)
      expect(state.submit).toHaveBeenCalledWith(
        expect.objectContaining({
          imageUrl: "https://cdn.example.test/f1.png",
        }),
      )
    })

    test("a picture whose conversion failed fails before anything is read or submitted", async () => {
      state.findFiles.mockResolvedValue([file({ status: "failed" })])
      await generateAiVideoHandler(ref)
      expect(state.fail).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: "videoStartImageInvalid" }),
      )
      expect(state.headObject).not.toHaveBeenCalled()
      expect(state.submit).not.toHaveBeenCalled()
    })

    test("a picture removed from the library fails as videoStartImageMissing", async () => {
      state.findFiles.mockResolvedValue([])
      await generateAiVideoHandler(ref)
      expect(state.fail).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: "videoStartImageMissing" }),
      )
      expect(state.submit).not.toHaveBeenCalled()
    })
  })

  test("a task id that cannot be written down is resultUnknown (it may be charged)", async () => {
    state.setProgress.mockRejectedValue(new Error("db down"))
    await generateAiVideoHandler(ref)
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "resultUnknown" }),
    )
    expect(state.poll).not.toHaveBeenCalled()
  })

  test("a job canceled during the submit is not followed, and the provider is asked to drop the task", async () => {
    state.setProgress.mockResolvedValue(false)
    await generateAiVideoHandler(ref)
    expect(state.poll).not.toHaveBeenCalled()
    expect(state.enqueuePoll).not.toHaveBeenCalled()
    expect(state.cancel).toHaveBeenCalledTimes(1)
    expect(state.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1" }),
    )
  })

  test("a provider that refuses that stop request still leaves the job alone", async () => {
    state.setProgress.mockResolvedValue(false)
    state.cancel.mockRejectedValue(new Error("409"))
    await generateAiVideoHandler(ref)
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.enqueuePoll).not.toHaveBeenCalled()
  })

  describe("a busy provider (429) at submit", () => {
    const busy = () =>
      state.submit.mockRejectedValue(
        new state.FakeVideoProviderError("rateLimited", "busy"),
      )

    test("the same claim submits again 15 s later instead of failing, and the lease covers the wait", async () => {
      busy()
      await generateAiVideoHandler(ref)
      expect(state.fail).not.toHaveBeenCalled()
      expect(state.finish).not.toHaveBeenCalled()
      expect(state.setProgress).not.toHaveBeenCalled()
      expect(state.renewLease).toHaveBeenCalledWith(
        expect.objectContaining({ attempt: 1, id: "job-1" }),
      )
      expect(state.enqueuePoll).toHaveBeenCalledWith(
        expect.objectContaining({ attempt: 1, delayMs: 15_000, step: 1 }),
      )
    })

    test("the next step, still with no task id, submits (it does not poll)", async () => {
      state.resume.mockResolvedValue({ attempt: 1, job: jobOf() })
      await pollAiVideoHandler({ ...ref, poll: { attempt: 1, step: 1 } })
      expect(state.submit).toHaveBeenCalledTimes(1)
      expect(state.setProgress).toHaveBeenCalledWith(
        expect.objectContaining({ providerTaskId: "task-1" }),
      )
    })

    test("after four waits it fails rateLimited and queues nothing more", async () => {
      busy()
      state.resume.mockResolvedValue({ attempt: 1, job: jobOf() })
      await pollAiVideoHandler({ ...ref, poll: { attempt: 1, step: 4 } })
      expect(state.fail).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: "rateLimited" }),
      )
      expect(state.enqueuePoll).not.toHaveBeenCalled()
    })
  })

  test("a failed queueing of the next poll does not fail the job", async () => {
    state.enqueuePoll.mockRejectedValue(new Error("redis down"))
    await generateAiVideoHandler(ref)
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.finish).not.toHaveBeenCalled()
  })
})

describe("pollAiVideoHandler", () => {
  const poll = (step = 3) =>
    pollAiVideoHandler({ ...ref, poll: { attempt: 1, step } })

  test("a poll of a claim that is gone (canceled or taken over) asks the provider nothing", async () => {
    state.resume.mockResolvedValue(null)
    await poll()
    expect(state.poll).not.toHaveBeenCalled()
    expect(state.enqueuePoll).not.toHaveBeenCalled()
  })

  test("a poll without its claim does nothing", async () => {
    await pollAiVideoHandler(ref)
    expect(state.resume).not.toHaveBeenCalled()
  })

  test("still pending queues the next step", async () => {
    await poll(3)
    expect(state.resume).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 1, id: "job-1" }),
    )
    expect(state.enqueuePoll).toHaveBeenCalledWith(
      expect.objectContaining({ step: 4, attempt: 1 }),
    )
  })

  const submittedAgo = (ms: number, extra: Record<string, unknown> = {}) => ({
    attempt: 1,
    job: jobOf({
      progress: {
        done: 0,
        total: 1,
        videoSubmittedAt: new Date(NOW.getTime() - ms).toISOString(),
        ...extra,
      },
      providerTaskId: "task-1",
    }),
  })
  const MINUTE = 60_000

  test("ten minutes in is still waiting, but the next ask is a minute away instead of ten seconds", async () => {
    state.resume.mockResolvedValue(submittedAgo(11 * MINUTE))
    await poll()
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.enqueuePoll).toHaveBeenCalledWith(
      expect.objectContaining({ delayMs: 60_000 }),
    )
    state.enqueuePoll.mockClear()
    state.resume.mockResolvedValue(submittedAgo(2 * MINUTE))
    await poll()
    expect(state.enqueuePoll).toHaveBeenCalledWith(
      expect.objectContaining({ delayMs: 10_000 }),
    )
  })

  test("a task still waiting 59 minutes after the submit keeps being followed", async () => {
    state.resume.mockResolvedValue(submittedAgo(59 * MINUTE))
    await poll()
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.cancel).not.toHaveBeenCalled()
    expect(state.enqueuePoll).toHaveBeenCalled()
  })

  test("sixty minutes after the submit: the provider is asked to stop, the job fails with videoTimeout, nothing is resubmitted", async () => {
    state.resume.mockResolvedValue(submittedAgo(60 * MINUTE))
    await poll()
    expect(state.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1" }),
    )
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "videoTimeout" }),
    )
    expect(state.submit).not.toHaveBeenCalled()
    expect(state.enqueuePoll).not.toHaveBeenCalled()
  })

  test("a provider that refuses the stop request does not change the outcome", async () => {
    state.resume.mockResolvedValue(submittedAgo(61 * MINUTE))
    state.cancel.mockRejectedValue(new Error("409"))
    await poll()
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "videoTimeout" }),
    )
  })

  test("a rejected key keeps the wait going and is remembered; ten minutes after the first rejection the job says integrationUnavailable", async () => {
    state.poll.mockResolvedValue({ status: "pending", unauthorized: true })
    state.resume.mockResolvedValue(submittedAgo(5 * MINUTE))
    await poll()
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.setProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        progress: expect.objectContaining({
          videoUnauthorizedSince: NOW.toISOString(),
        }),
      }),
    )
    expect(state.enqueuePoll).toHaveBeenCalled()

    state.enqueuePoll.mockClear()
    state.resume.mockResolvedValue(
      submittedAgo(20 * MINUTE, {
        videoUnauthorizedSince: new Date(
          NOW.getTime() - 10 * MINUTE,
        ).toISOString(),
      }),
    )
    await poll()
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "integrationUnavailable" }),
    )
    expect(state.enqueuePoll).not.toHaveBeenCalled()
  })

  test("a key rejected right after the submit keeps the time of the submit", async () => {
    state.poll.mockResolvedValue({ status: "pending", unauthorized: true })
    await generateAiVideoHandler({ jobId: "job-1", workspaceId: "ws-1" })

    expect(state.setProgress.mock.calls.at(-1)?.[0].progress).toMatchObject({
      videoSubmittedAt: NOW.toISOString(),
      videoUnauthorizedSince: NOW.toISOString(),
    })
  })

  test("9 minutes after the first rejection it still waits", async () => {
    state.poll.mockResolvedValue({ status: "pending", unauthorized: true })
    state.resume.mockResolvedValue(
      submittedAgo(20 * MINUTE, {
        videoUnauthorizedSince: new Date(
          NOW.getTime() - 9 * MINUTE,
        ).toISOString(),
      }),
    )
    await poll()
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.enqueuePoll).toHaveBeenCalled()
  })

  test("a poll the provider answers clears the rejection mark", async () => {
    state.resume.mockResolvedValue(
      submittedAgo(20 * MINUTE, {
        videoUnauthorizedSince: new Date(
          NOW.getTime() - 5 * MINUTE,
        ).toISOString(),
      }),
    )
    await poll()
    const written = state.setProgress.mock.calls[0]?.[0].progress
    expect(written).not.toHaveProperty("videoUnauthorizedSince")
    expect(state.fail).not.toHaveBeenCalled()
  })

  test("an account disconnected mid-job reads the same: wait without asking anyone, then integrationUnavailable", async () => {
    state.resolveProvider.mockResolvedValue(null)
    state.resume.mockResolvedValue(submittedAgo(5 * MINUTE))
    await poll()
    expect(state.poll).not.toHaveBeenCalled()
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.enqueuePoll).toHaveBeenCalled()

    state.resume.mockResolvedValue(
      submittedAgo(30 * MINUTE, {
        videoUnauthorizedSince: new Date(
          NOW.getTime() - 11 * MINUTE,
        ).toISOString(),
      }),
    )
    await poll()
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "integrationUnavailable" }),
    )
  })

  const leaseCalls = () =>
    state.renewLease.mock.calls.filter(([props]) => props.until !== undefined)

  test("the lease is pushed past the wait before the next poll, so a busy queue cannot make the job look dead", async () => {
    state.resume.mockResolvedValue(submittedAgo(11 * MINUTE))
    await poll()

    // 60 s of waiting plus the longest a job may wait for a free worker (15
    // minutes), under this claim's fence.
    expect(leaseCalls()).toEqual([
      [
        expect.objectContaining({
          attempt: 1,
          id: "job-1",
          until: new Date(NOW.getTime() + 60_000 + 15 * MINUTE),
        }),
      ],
    ])
    const [leased, queued] = [
      state.renewLease.mock.invocationCallOrder.at(-1) as number,
      state.enqueuePoll.mock.invocationCallOrder[0] as number,
    ]
    expect(leased).toBeLessThan(queued)
  })

  test("the first polls are covered too: 10 s of waiting plus the queue's own", async () => {
    await poll()
    expect(leaseCalls()[0]?.[0].until).toEqual(
      new Date(NOW.getTime() + 10_000 + 15 * MINUTE),
    )
  })

  test("a claim that is gone when the lease is renewed queues nothing", async () => {
    state.renewLease.mockResolvedValue(false)
    await poll()
    expect(state.enqueuePoll).not.toHaveBeenCalled()
  })

  test("a canceled job asks the provider to drop the task once and polls nothing", async () => {
    state.canceledTaskId.mockResolvedValue("task-1")
    await poll()
    expect(state.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1" }),
    )
    expect(state.resume).not.toHaveBeenCalled()
    expect(state.poll).not.toHaveBeenCalled()
    expect(state.enqueuePoll).not.toHaveBeenCalled()
  })

  test("a task the provider failed fails the job", async () => {
    state.poll.mockResolvedValue({ reason: "bad", status: "failed" })
    await poll()
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "videoFailed" }),
    )
  })

  test("the provider's own detail is stored with the generic code", async () => {
    state.poll.mockResolvedValue({
      detail: "InternalServiceError: boom",
      reason: "InternalServiceError",
      status: "failed",
    })
    await poll()
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "videoFailed",
        errorDetail: "InternalServiceError: boom",
      }),
    )
  })

  test("a task the provider failed with a known code fails the job with that code", async () => {
    state.poll.mockResolvedValue({
      errorCode: "videoContentRejected",
      reason: "OutputVideoSensitiveContentDetected",
      status: "failed",
    })
    await poll()
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "videoContentRejected" }),
    )
  })

  test("a finished video is downloaded through the guarded importer and saved as an AI library file", async () => {
    state.poll.mockResolvedValue({
      status: "done",
      videoUrl: "https://ark-content.example.test/v.mp4",
    })
    state.importer.mockResolvedValue({
      height: null,
      mimeType: "video/mp4",
      name: "v.mp4",
      size: 1234,
      width: null,
    })
    state.createFile.mockResolvedValue({ id: "file-9" })

    await poll()

    expect(state.importer).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedMimeTypes: expect.arrayContaining(["video/mp4"]),
        url: "https://ark-content.example.test/v.mp4",
      }),
    )
    const input = state.importer.mock.calls[0]?.[0]
    expect(input.maxBytes).toBeGreaterThan(0)
    expect(input.path).toMatch(LIBRARY_PATH)
    expect(state.createFile).toHaveBeenCalledWith(
      expect.objectContaining({
        aiGenerated: true,
        mimeType: "video/mp4",
        path: input.path,
        workspaceId: "ws-1",
      }),
    )
    expect(state.finish).toHaveBeenCalledWith(
      expect.objectContaining({ resultFileIds: ["file-9"] }),
    )
    expect(state.fail).not.toHaveBeenCalled()
  })

  const done = () =>
    state.poll.mockResolvedValue({
      status: "done",
      videoUrl: "https://ark-content.example.test/v.mp4",
    })
  const saved = {
    height: null,
    mimeType: "video/mp4",
    name: "v.mp4",
    size: 1234,
    width: null,
  }

  test("a download the guard refuses for good fails the job at once and saves nothing", async () => {
    state.poll.mockResolvedValue({
      status: "done",
      videoUrl: "http://169.254.169.254/v.mp4",
    })
    state.importer.mockRejectedValue(
      new MediaImportRefusedError("The provided URL is not allowed"),
    )
    await poll()
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "videoDownloadFailed" }),
    )
    expect(state.createFile).not.toHaveBeenCalled()
    expect(state.enqueuePoll).not.toHaveBeenCalled()
  })

  test("a download that fails once for a temporary reason is tried again on the next step and then succeeds", async () => {
    done()
    state.importer.mockRejectedValueOnce(
      new MediaImportRefusedError("The file could not be downloaded", {
        retryable: true,
      }),
    )

    await poll()

    expect(state.fail).not.toHaveBeenCalled()
    expect(state.finish).not.toHaveBeenCalled()
    expect(state.setProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        progress: expect.objectContaining({
          videoReadyAt: NOW.toISOString(),
        }),
      }),
    )
    expect(state.enqueuePoll).toHaveBeenCalledWith(
      expect.objectContaining({ step: 4 }),
    )

    state.importer.mockResolvedValue(saved)
    state.createFile.mockResolvedValue({ id: "file-9" })
    await poll(4)
    expect(state.finish).toHaveBeenCalledWith(
      expect.objectContaining({ resultFileIds: ["file-9"] }),
    )
  })

  test("a storage error while saving is tried again like a network error", async () => {
    done()
    state.importer.mockRejectedValue(new Error("s3 reset"))
    await poll()
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.enqueuePoll).toHaveBeenCalled()
  })

  test("thirty minutes after the video was ready the retries stop", async () => {
    done()
    state.importer.mockRejectedValue(
      new MediaImportRefusedError("reset", { retryable: true }),
    )
    state.resume.mockResolvedValue(
      submittedAgo(40 * MINUTE, {
        videoReadyAt: new Date(NOW.getTime() - 30 * MINUTE).toISOString(),
      }),
    )
    await poll()
    expect(state.fail).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "videoDownloadFailed" }),
    )
    expect(state.enqueuePoll).not.toHaveBeenCalled()
  })

  test("a video served as octet-stream is accepted when its first bytes are an mp4, and is stored as video/mp4", async () => {
    done()
    state.importer.mockResolvedValue(saved)
    state.createFile.mockResolvedValue({ id: "file-9" })

    await poll()

    const input = state.importer.mock.calls[0]?.[0]
    expect(input.allowedMimeTypes).toEqual(
      expect.arrayContaining([
        "video/mp4",
        "binary/octet-stream",
        "application/octet-stream",
      ]),
    )
    expect(input.storeMimeType).toBe("video/mp4")
    const mp4 = Buffer.concat([
      Buffer.from([0, 0, 0, 0x20]),
      Buffer.from("ftypisom"),
    ])
    expect(input.verifyHead(mp4)).toBe(true)
    expect(input.verifyHead(Buffer.from("<html><head></head>"))).toBe(false)
  })

  test("an object whose library row failed to save is removed again, and the save is tried again later", async () => {
    state.poll.mockResolvedValue({
      status: "done",
      videoUrl: "https://x/v.mp4",
    })
    state.importer.mockResolvedValue({
      height: null,
      mimeType: "video/mp4",
      name: "v.mp4",
      size: 1,
      width: null,
    })
    state.createFile.mockRejectedValue(new Error("db"))
    state.deleteObject.mockResolvedValue(undefined)

    await poll()

    expect(state.deleteObject).toHaveBeenCalledTimes(1)
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.enqueuePoll).toHaveBeenCalled()
  })
})
