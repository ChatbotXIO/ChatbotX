import { Readable } from "node:stream"
import { UnrecoverableError } from "bullmq"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deleteObject: vi.fn(),
  findById: vi.fn(),
  headObject: vi.fn(),
  getObjectStream: vi.fn(),
  hasZscale: vi.fn(),
  normalizeImageBytes: vi.fn(),
  normalizeVideoFile: vi.fn(),
  putObject: vi.fn(),
  settle: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  mediaLibraryFileService: { findById: mocks.findById },
  mediaLibraryService: { settleNormalization: mocks.settle },
  withBlockedOwnerGuard: async (
    _workspaceId: string,
    run: () => Promise<void>,
  ) => await run(),
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    deleteObject: mocks.deleteObject,
    headObject: mocks.headObject,
    getObjectStream: mocks.getObjectStream,
    putObject: mocks.putObject,
  },
}))
vi.mock("../src/env", () => ({
  env: { FFMPEG_PATH: "ffmpeg", FFPROBE_PATH: "ffprobe" },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("../src/media-normalize/normalize-image", () => ({
  normalizeImageBytes: mocks.normalizeImageBytes,
}))
vi.mock("../src/media-normalize/normalize-video", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/media-normalize/normalize-video")
  >()),
  ffmpegHasZscale: mocks.hasZscale,
  normalizeVideoFile: mocks.normalizeVideoFile,
}))

const { processMediaNormalizeJob } = await import(
  "../src/media-normalize/process-job"
)
const { NormalizeTimeoutError } = await import(
  "../src/media-normalize/normalize-video"
)
const { UnreadableMediaError } = await import("../src/media-normalize/probe")

const WS = "ws-1"
const file = (overrides: Record<string, unknown> = {}) => ({
  id: "f-1",
  mimeType: "video/quicktime",
  path: `public/space/${WS}/media-library/orig`,
  size: 5000,
  status: "processing",
  workspaceId: WS,
  ...overrides,
})
const videoJob = {
  data: { fileId: "f-1", workspaceId: WS },
  type: "normalizeVideo",
} as const
const imageJob = { ...videoJob, type: "normalizeImage" } as const
const firstAttempt = { attemptsMade: 0, maxAttempts: 2 }
const lastAttempt = { attemptsMade: 1, maxAttempts: 2 }

const probe = {
  audio: null,
  durationMs: 4000,
  fastStartMp4: true,
  isMp4Container: true,
  size: 10,
  video: {
    avgFps: 30,
    codec: "h264",
    colorTransfer: null,
    height: 1920,
    pixFmt: "yuv420p",
    rFps: 30,
    rotation: 0,
    width: 1080,
  },
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findById.mockResolvedValue(file())
  mocks.settle.mockResolvedValue(true)
  mocks.getObjectStream.mockResolvedValue({
    stream: Readable.from([Buffer.from("video")]),
  })
  mocks.headObject.mockResolvedValue({ ContentLength: 5000 })
  mocks.putObject.mockResolvedValue(undefined)
  mocks.deleteObject.mockResolvedValue(undefined)
  mocks.hasZscale.mockResolvedValue(false)
})

// First in the file: the check's answer is kept for the life of the module.
describe("the tone-map (zscale) check", () => {
  test("a failed check is not kept: the job fails as a temporary error and the next job asks again", async () => {
    mocks.normalizeVideoFile.mockResolvedValue({ action: "skip", probe })
    mocks.hasZscale
      .mockRejectedValueOnce(new Error("ffmpeg could not list its filters"))
      .mockResolvedValue(true)

    await expect(
      processMediaNormalizeJob(videoJob, firstAttempt),
    ).rejects.not.toBeInstanceOf(UnrecoverableError)
    expect(mocks.settle).not.toHaveBeenCalled()

    mocks.getObjectStream.mockResolvedValue({
      stream: Readable.from([Buffer.from("video")]),
    })
    await processMediaNormalizeJob(videoJob, firstAttempt)
    await processMediaNormalizeJob(videoJob, firstAttempt)

    expect(mocks.hasZscale).toHaveBeenCalledTimes(2)
    expect(mocks.normalizeVideoFile).toHaveBeenLastCalledWith(
      expect.objectContaining({ canToneMap: true }),
    )
  })
})

describe("processMediaNormalizeJob", () => {
  test("a file that is no longer processing is left alone", async () => {
    mocks.findById.mockResolvedValue(file({ status: "ready" }))

    await processMediaNormalizeJob(videoJob, firstAttempt)

    expect(mocks.getObjectStream).not.toHaveBeenCalled()
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  test("a deleted file is left alone", async () => {
    mocks.findById.mockResolvedValue(null)

    await processMediaNormalizeJob(videoJob, firstAttempt)

    expect(mocks.settle).not.toHaveBeenCalled()
  })

  test("a compliant video becomes ready as it is, with its size and length", async () => {
    mocks.normalizeVideoFile.mockResolvedValue({ action: "skip", probe })

    await processMediaNormalizeJob(videoJob, firstAttempt)

    expect(mocks.putObject).not.toHaveBeenCalled()
    expect(mocks.settle).toHaveBeenCalledWith({
      fileId: "f-1",
      result: { durationMs: 4000, height: 1920, kind: "ready", width: 1080 },
      workspaceId: WS,
    })
  })

  test("a converted video is stored under a new key, the original is kept and named", async () => {
    mocks.normalizeVideoFile.mockResolvedValue({
      action: "converted",
      output: import.meta.filename,
      probe,
    })

    await processMediaNormalizeJob(videoJob, firstAttempt)

    const key = mocks.putObject.mock.calls[0]?.[0] as string
    expect(key).toMatch(new RegExp(`^public/space/${WS}/media-library/`))
    expect(key).not.toBe(file().path)
    expect(mocks.settle.mock.calls[0]?.[0].result).toMatchObject({
      kind: "ready",
      replacement: {
        mimeType: "video/mp4",
        originalPath: file().path,
        path: key,
      },
    })
    expect(mocks.deleteObject).not.toHaveBeenCalled()
  })

  test("when the file was settled meanwhile the new object is removed", async () => {
    mocks.normalizeVideoFile.mockResolvedValue({
      action: "converted",
      output: import.meta.filename,
      probe,
    })
    mocks.settle.mockResolvedValue(false)

    await processMediaNormalizeJob(videoJob, firstAttempt)

    expect(mocks.deleteObject).toHaveBeenCalledWith(
      mocks.putObject.mock.calls[0]?.[0],
    )
  })

  test("a video whose stored size is over 1 GiB fails as tooLarge without being downloaded, whatever the row says", async () => {
    mocks.headObject.mockResolvedValue({ ContentLength: 1024 ** 3 + 1 })

    await expect(
      processMediaNormalizeJob(videoJob, firstAttempt),
    ).rejects.toBeInstanceOf(UnrecoverableError)

    expect(mocks.getObjectStream).not.toHaveBeenCalled()
    expect(mocks.settle.mock.calls[0]?.[0].result).toEqual({
      kind: "failed",
      reason: "tooLarge",
    })
  })

  test("a download that outgrows the cap is stopped as tooLarge", async () => {
    mocks.headObject.mockResolvedValue({ ContentLength: 10 })
    mocks.getObjectStream.mockResolvedValue({
      stream: Readable.from(
        (function* () {
          // Only `length` is read before the cap trips, so no real GiB is allocated.
          yield { length: 1024 ** 3 + 1 } as Buffer
        })(),
      ),
    })

    await expect(
      processMediaNormalizeJob(videoJob, firstAttempt),
    ).rejects.toBeInstanceOf(UnrecoverableError)

    expect(mocks.normalizeVideoFile).not.toHaveBeenCalled()
    expect(mocks.settle.mock.calls[0]?.[0].result).toEqual({
      kind: "failed",
      reason: "tooLarge",
    })
  })

  test.each([
    "tooLong",
    "noVideoStream",
    "hdrUnsupported",
    "unreadable",
  ])("a refused video (%s) fails for good with that reason", async (reason) => {
    mocks.normalizeVideoFile.mockResolvedValue({ action: "refuse", reason })

    await expect(
      processMediaNormalizeJob(videoJob, firstAttempt),
    ).rejects.toBeInstanceOf(UnrecoverableError)

    expect(mocks.settle.mock.calls[0]?.[0].result).toEqual({
      kind: "failed",
      reason,
    })
  })

  test("a file ffprobe cannot read fails as unreadable on the first attempt", async () => {
    mocks.normalizeVideoFile.mockRejectedValue(new UnreadableMediaError("x"))

    await expect(
      processMediaNormalizeJob(videoJob, firstAttempt),
    ).rejects.toBeInstanceOf(UnrecoverableError)

    expect(mocks.settle.mock.calls[0]?.[0].result).toEqual({
      kind: "failed",
      reason: "unreadable",
    })
  })

  test("a timeout fails as timeout at once (the seller may retry)", async () => {
    mocks.normalizeVideoFile.mockRejectedValue(new NormalizeTimeoutError())

    await expect(
      processMediaNormalizeJob(videoJob, firstAttempt),
    ).rejects.toBeInstanceOf(UnrecoverableError)

    expect(mocks.settle.mock.calls[0]?.[0].result).toEqual({
      kind: "failed",
      reason: "timeout",
    })
  })

  test("a temporary error is retried, and fails the file only on the last attempt", async () => {
    mocks.normalizeVideoFile.mockRejectedValue(new Error("ENOSPC"))

    await expect(
      processMediaNormalizeJob(videoJob, firstAttempt),
    ).rejects.toThrow("ENOSPC")
    expect(mocks.settle).not.toHaveBeenCalled()

    await expect(
      processMediaNormalizeJob(videoJob, lastAttempt),
    ).rejects.toBeInstanceOf(UnrecoverableError)
    expect(mocks.settle.mock.calls[0]?.[0].result).toEqual({
      kind: "failed",
      reason: "processingFailed",
    })
  })

  describe("images", () => {
    beforeEach(() => {
      mocks.findById.mockResolvedValue(file({ mimeType: "image/png" }))
      mocks.getObjectStream.mockResolvedValue({
        stream: Readable.from([Buffer.from("png")]),
      })
    })

    test("a small image is kept as it is, with its dimensions", async () => {
      mocks.normalizeImageBytes.mockResolvedValue({
        action: "keep",
        height: 800,
        width: 600,
      })

      await processMediaNormalizeJob(imageJob, firstAttempt)

      expect(mocks.putObject).not.toHaveBeenCalled()
      expect(mocks.settle.mock.calls[0]?.[0].result).toEqual({
        durationMs: null,
        height: 800,
        kind: "ready",
        width: 600,
      })
    })

    test("a converted image replaces the object and keeps the original", async () => {
      mocks.normalizeImageBytes.mockResolvedValue({
        action: "converted",
        bytes: Buffer.from("jpeg"),
        height: 900,
        mimeType: "image/jpeg",
        width: 1440,
      })

      await processMediaNormalizeJob(imageJob, firstAttempt)

      expect(mocks.settle.mock.calls[0]?.[0].result).toMatchObject({
        kind: "ready",
        replacement: {
          mimeType: "image/jpeg",
          originalPath: file().path,
          size: 4,
        },
        width: 1440,
      })
    })

    test("an image that cannot be decoded fails as unreadable", async () => {
      mocks.normalizeImageBytes.mockResolvedValue({ action: "refuse" })

      await expect(
        processMediaNormalizeJob(imageJob, firstAttempt),
      ).rejects.toBeInstanceOf(UnrecoverableError)

      expect(mocks.settle.mock.calls[0]?.[0].result).toEqual({
        kind: "failed",
        reason: "unreadable",
      })
    })
  })
})
