import { Readable } from "node:stream"
import sharp from "sharp"
import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  claimed: undefined as unknown,
  drawPostImage: vi.fn(),
  fail: vi.fn(),
  findById: vi.fn(),
  findFiles: vi.fn(),
  getObject: vi.fn(),
  headObject: vi.fn(),
  renderSlide: vi.fn(),
  save: vi.fn(),
  setProgress: vi.fn(),
  track: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  aiMediaJobService: { setProgress: state.setProgress },
  mediaLibraryFileService: { findById: state.findById },
  mediaLibraryService: { findFiles: state.findFiles },
}))
vi.mock("@chatbotx.io/business/dynamic-image/post-frames", () => ({
  renderSlide: state.renderSlide,
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    // The stored object (`getObject` holds its bytes): its size, then a stream of it.
    headObject: state.headObject,
    getObjectStream: async () => ({
      stream: Readable.from([await state.getObject()]),
    }),
  },
}))
vi.mock("../src/post-studio/draw-post-image", () => ({
  drawPostImage: state.drawPostImage,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("../src/post-studio/save-library-file", () => ({
  saveGeneratedLibraryFile: state.save,
}))
// Runs the work with a fake claim: the claim helper has its own tests.
vi.mock("../src/post-studio/run-claimed-media-job", () => ({
  runClaimedAiMediaJob: async (
    _ref: unknown,
    work: (claimed: unknown) => Promise<string[]>,
  ) => await work(state.claimed),
}))

const { normalisePublishTarget } = await import(
  "@chatbotx.io/utils/post-publishing"
)
const { ClaimLostError } = await import("../src/post-studio/library-image")
const { renderCarouselHandler } = await import(
  "../src/post-studio/handlers/render-carousel"
)

const ref = { jobId: "job-1", workspaceId: "ws-1" }
const SLIDE_JPEG_NAME = /^slide-\d+\.jpg$/
type Slide = {
  body: string | null
  headline: string
  mediaFileId: string | null
}
const slides = (count: number, mediaFileId: string | null = "img"): Slide[] =>
  Array.from({ length: count }, (_, index) => ({
    body: index === 0 ? "Body" : null,
    headline: `Slide ${index + 1}`,
    mediaFileId: mediaFileId && `${mediaFileId}-${index}`,
  }))
const useJob = (props: {
  language?: string
  progress?: Record<string, unknown>
  resultFileIds?: string[]
  slides: Slide[]
}) => {
  state.claimed = {
    attempt: 1,
    fail: state.fail,
    job: {
      id: "job-1",
      input: {
        kind: "carousel",
        slides: props.slides,
        ...(props.language ? { language: props.language } : {}),
      },
      progress: props.progress ?? { done: 0, total: props.slides.length },
      resultFileIds: props.resultFileIds ?? [],
      workspaceId: "ws-1",
    },
    signal: new AbortController().signal,
    track: state.track,
  }
}
const savedNames = () => state.save.mock.calls.map((call) => call[0].name)
const saved = (name: string) =>
  state.save.mock.calls.find((call) => call[0].name === name)?.[0]

const libraryFile = (id: string, extra: Record<string, unknown> = {}) => ({
  aiGenerated: false,
  id,
  mimeType: "image/jpeg",
  path: `p/${id}`,
  size: 100,
  status: "ready",
  ...extra,
})

/** What `renderSlide` answers: a PNG of the slide's 4:5 frame (small, for speed). */
const SLIDE_PNG = await sharp({
  create: {
    background: { alpha: 1, b: 40, g: 80, r: 200 },
    channels: 4,
    height: 135,
    width: 108,
  },
})
  .png()
  .toBuffer()

beforeEach(() => {
  vi.resetAllMocks()
  state.findFiles.mockImplementation(async ({ ids }: { ids: string[] }) =>
    ids.map((id) => libraryFile(id)),
  )
  state.findById.mockImplementation(async ({ id }: { id: string }) =>
    libraryFile(id),
  )
  state.getObject.mockResolvedValue(Buffer.from("bytes"))
  state.headObject.mockResolvedValue({ ContentLength: 5 })
  state.renderSlide.mockResolvedValue(SLIDE_PNG)
  state.setProgress.mockResolvedValue(true)
  state.save.mockImplementation(async (props: { name: string }) =>
    props.name.replace(".png", "").replace(".jpg", ""),
  )
})

describe("renderCarouselHandler", () => {
  test("the finished slides are JPEG files that an Instagram carousel accepts", async () => {
    useJob({ slides: slides(3) })

    await renderCarouselHandler(ref)

    const files: { bytes: Buffer; mimeType: string; name: string }[] =
      state.save.mock.calls.map((call) => call[0])
    for (const file of files) {
      expect(file.mimeType).toBe("image/jpeg")
      expect(file.name).toMatch(SLIDE_JPEG_NAME)
      expect((await sharp(file.bytes).metadata()).format).toBe("jpeg")
    }
    const { issues } = normalisePublishTarget({
      contentType: "carousel",
      linkUrl: null,
      media: files.map((file) => ({
        durationMs: null,
        kind: "image",
        mimeType: file.mimeType,
        size: file.bytes.byteLength,
      })),
      options: {},
      provider: "instagram",
      text: null,
    })
    expect(issues).toEqual([])
  })

  test("5 slides make 5 library files, in order, with progress per slide", async () => {
    useJob({ slides: slides(5) })

    // The ids, in slide order, are the job's result.
    await expect(renderCarouselHandler(ref)).resolves.toEqual([
      "slide-1",
      "slide-2",
      "slide-3",
      "slide-4",
      "slide-5",
    ])
    expect(savedNames()).toEqual([
      "slide-1.jpg",
      "slide-2.jpg",
      "slide-3.jpg",
      "slide-4.jpg",
      "slide-5.jpg",
    ])
    expect(state.track.mock.calls.map((call) => call[0])).toEqual([
      "slide-1",
      "slide-2",
      "slide-3",
      "slide-4",
      "slide-5",
    ])
    expect(state.renderSlide.mock.calls.map((call) => call[0].index)).toEqual([
      0, 1, 2, 3, 4,
    ])
    expect(state.renderSlide.mock.calls[0][0]).toMatchObject({
      slide: { body: "Body", headline: "Slide 1" },
      total: 5,
    })
    expect(state.setProgress.mock.calls.at(-1)?.[0]).toMatchObject({
      progress: { done: 5, total: 5 },
      resultFileIds: ["slide-1", "slide-2", "slide-3", "slide-4", "slide-5"],
    })
  })

  test("a slide without a picture gets an AI picture of its text; only that slide's file is labelled AI", async () => {
    state.drawPostImage.mockResolvedValue({
      bytes: Buffer.from("ai"),
      mimeType: "image/jpeg",
    })
    useJob({
      slides: [
        { body: null, headline: "Real", mediaFileId: "img-0" },
        { body: "Drawn body", headline: "Drawn", mediaFileId: null },
      ],
    })

    await renderCarouselHandler(ref)

    expect(state.drawPostImage).toHaveBeenCalledTimes(1)
    expect(state.drawPostImage).toHaveBeenCalledWith(
      expect.objectContaining({
        aspect: "4:5",
        text: "Drawn. Drawn body",
        workspaceId: "ws-1",
      }),
    )
    expect(saved("slide-1.jpg")?.aiGenerated).toBe(false)
    expect(saved("slide-2.jpg")?.aiGenerated).toBe(true)
    // The drawn background is saved at once and recorded by slide position.
    expect(saved("slide-background-2.jpg")?.aiGenerated).toBe(true)
    expect(state.setProgress.mock.calls[1][0]).toMatchObject({
      progress: { sceneImageFileIds: [null, "slide-background-2"] },
    })
  })

  test("an AI background is described in the job's language", async () => {
    state.drawPostImage.mockResolvedValue({
      bytes: Buffer.from("ai"),
      mimeType: "image/jpeg",
    })
    useJob({ language: "ja", slides: slides(2, null) })

    await renderCarouselHandler(ref)

    expect(state.drawPostImage).toHaveBeenCalledTimes(2)
    for (const [call] of state.drawPostImage.mock.calls) {
      expect(call).toMatchObject({ language: "ja" })
    }
  })

  test("two AI-background slides out of five give exactly two AI files", async () => {
    state.drawPostImage.mockResolvedValue({
      bytes: Buffer.from("ai"),
      mimeType: "image/jpeg",
    })
    const list = slides(5)
    list[1].mediaFileId = null
    list[3].mediaFileId = null
    useJob({ slides: list })

    await renderCarouselHandler(ref)

    const labelled = state.save.mock.calls
      .map((call) => call[0])
      .filter((call) => SLIDE_JPEG_NAME.test(call.name))
      .filter((call) => call.aiGenerated)
    expect(labelled.map((call) => call.name)).toEqual([
      "slide-2.jpg",
      "slide-4.jpg",
    ])
  })

  test("a claim that takes over keeps the finished slides and the drawn backgrounds, and pays for nothing again", async () => {
    useJob({
      progress: { done: 1, total: 2, sceneImageFileIds: [null, "bg-2"] },
      resultFileIds: ["slide-1"],
      slides: [
        { body: null, headline: "Real", mediaFileId: "img-0" },
        { body: null, headline: "Drawn", mediaFileId: null },
      ],
    })
    state.findById.mockImplementation(async ({ id }: { id: string }) =>
      libraryFile(id, { aiGenerated: id === "bg-2" }),
    )

    await renderCarouselHandler(ref)

    expect(state.drawPostImage).not.toHaveBeenCalled()
    expect(state.renderSlide).toHaveBeenCalledTimes(1)
    expect(savedNames()).toEqual(["slide-2.jpg"])
    expect(saved("slide-2.jpg")?.aiGenerated).toBe(true)
    // The kept slide is tracked so it is deleted with the job if the result does not use it.
    expect(state.track).toHaveBeenCalledWith("slide-1")
  })

  test("a recorded background that is gone is drawn again", async () => {
    state.findById.mockImplementation(async ({ id }: { id: string }) =>
      id === "bg-1" ? null : libraryFile(id),
    )
    state.drawPostImage.mockResolvedValue({
      bytes: Buffer.from("ai"),
      mimeType: "image/jpeg",
    })
    useJob({
      progress: { done: 0, total: 1, sceneImageFileIds: ["bg-1"] },
      slides: [{ body: null, headline: "Drawn", mediaFileId: null }],
    })

    await renderCarouselHandler(ref)

    expect(state.drawPostImage).toHaveBeenCalledTimes(1)
  })

  test("a library background that is gone fails the job before anything is drawn or paid for", async () => {
    state.findById.mockImplementation(async ({ id }: { id: string }) =>
      id === "img-1" ? null : libraryFile(id),
    )
    useJob({
      slides: [
        { body: null, headline: "Drawn", mediaFileId: null },
        { body: null, headline: "Gone", mediaFileId: "img-1" },
      ],
    })

    await expect(renderCarouselHandler(ref)).resolves.toEqual([])

    expect(state.fail).toHaveBeenCalledWith("sceneImageMissing")
    expect(state.drawPostImage).not.toHaveBeenCalled()
    expect(state.save).not.toHaveBeenCalled()
  })

  test("an oversized library picture on slide 2 fails the job and slide 1 is never drawn by the AI", async () => {
    // The row says 100 bytes (what the client declared); storage says 26 MB.
    state.headObject.mockResolvedValue({ ContentLength: 26 * 1024 * 1024 })
    useJob({
      slides: [
        { body: null, headline: "Drawn", mediaFileId: null },
        { body: null, headline: "Huge", mediaFileId: "img-1" },
      ],
    })

    await renderCarouselHandler(ref)

    expect(state.fail).toHaveBeenCalledWith("sceneImageInvalid")
    expect(state.drawPostImage).not.toHaveBeenCalled()
    expect(state.save).not.toHaveBeenCalled()
    expect(state.getObject).not.toHaveBeenCalled()
  })

  test("a library picture whose conversion failed fails the job before anything is read", async () => {
    state.findById.mockImplementation(async ({ id }: { id: string }) =>
      libraryFile(id, { status: "failed" }),
    )
    useJob({ slides: slides(1) })

    await renderCarouselHandler(ref)

    expect(state.fail).toHaveBeenCalledWith("sceneImageInvalid")
    expect(state.headObject).not.toHaveBeenCalled()
  })

  test("a picture imported from a URL for this job, still being converted, is used as stored", async () => {
    state.findById.mockImplementation(async ({ id }: { id: string }) =>
      libraryFile(id, { status: "processing" }),
    )
    useJob({ slides: slides(1) })

    await expect(renderCarouselHandler(ref)).resolves.toEqual(["slide-1"])
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.drawPostImage).not.toHaveBeenCalled()
  })

  test("a library picture that cannot be decoded on slide 2 fails before the AI draws slide 1", async () => {
    state.renderSlide.mockRejectedValue(new Error("corrupt"))
    useJob({
      slides: [
        { body: null, headline: "Drawn", mediaFileId: null },
        { body: null, headline: "Corrupt", mediaFileId: "img-1" },
      ],
    })

    await renderCarouselHandler(ref)

    expect(state.fail).toHaveBeenCalledWith("sceneImageInvalid")
    expect(state.drawPostImage).not.toHaveBeenCalled()
  })

  test("no image AI fails the job with its code and saves no slide", async () => {
    state.drawPostImage.mockResolvedValue({
      errorCode: "imageModelUnavailable",
    })
    useJob({ slides: slides(3, null) })

    await renderCarouselHandler(ref)

    expect(state.fail).toHaveBeenCalledWith("imageModelUnavailable")
    expect(state.drawPostImage).toHaveBeenCalledTimes(1)
    expect(state.renderSlide).not.toHaveBeenCalled()
  })

  test("a picture that cannot be decoded fails the job", async () => {
    state.renderSlide.mockRejectedValue(new Error("too large"))
    useJob({ slides: slides(2) })

    await renderCarouselHandler(ref)

    expect(state.fail).toHaveBeenCalledWith("sceneImageInvalid")
  })

  test("a job canceled midway stops at the next write and saves no more slides", async () => {
    state.setProgress.mockResolvedValueOnce(true).mockResolvedValue(false)
    useJob({ slides: slides(5) })

    await expect(renderCarouselHandler(ref)).rejects.toBeInstanceOf(
      ClaimLostError,
    )

    // The helper deletes everything tracked when the claim is lost.
    expect(savedNames()).toEqual(["slide-1.jpg", "slide-2.jpg"])
    expect(state.track.mock.calls.map((call) => call[0])).toEqual([
      "slide-1",
      "slide-2",
    ])
    expect(state.fail).not.toHaveBeenCalled()
  })

  test("the finished slides of an earlier claim are looked up with one query", async () => {
    useJob({
      resultFileIds: ["slide-1", "slide-2"],
      slides: slides(4),
    })

    await renderCarouselHandler(ref)

    expect(state.findFiles).toHaveBeenCalledTimes(1)
    expect(state.findFiles).toHaveBeenCalledWith({
      ids: ["slide-1", "slide-2"],
      workspaceId: "ws-1",
    })
    expect(savedNames()).toEqual(["slide-3.jpg", "slide-4.jpg"])
  })

  test("5 AI slides report done 1, 2, 3, 4, 5 while they are drawn", async () => {
    state.drawPostImage.mockResolvedValue({
      bytes: Buffer.from("ai"),
      mimeType: "image/jpeg",
    })
    useJob({ slides: slides(5, null) })
    // The pictures are drawn one at a time: record `done` at each draw.
    const doneAtDraw: number[] = []
    state.drawPostImage.mockImplementation(() => {
      doneAtDraw.push(
        Math.max(
          0,
          ...state.setProgress.mock.calls.map((c) => c[0].progress.done),
        ),
      )
      return Promise.resolve({
        bytes: Buffer.from("ai"),
        mimeType: "image/jpeg",
      })
    })

    await renderCarouselHandler(ref)

    // Before the 1st draw nothing is done, before the 2nd one slide is, and so on.
    expect(doneAtDraw).toEqual([0, 1, 2, 3, 4])
    const dones = state.setProgress.mock.calls.map(
      (call) => call[0].progress.done,
    )
    expect(dones).toEqual([...dones].sort((a, b) => a - b))
    expect([...new Set(dones)]).toEqual([0, 1, 2, 3, 4, 5])
  })

  test("the reported progress never goes back, even after a claim took over", async () => {
    state.drawPostImage.mockResolvedValue({
      bytes: Buffer.from("ai"),
      mimeType: "image/jpeg",
    })
    const list = slides(4)
    list[3].mediaFileId = null
    useJob({
      // An earlier claim wrote done: 3; this claim's job row still says 1.
      progress: { done: 1, total: 4 },
      resultFileIds: ["slide-1", "slide-2", "slide-3"],
      slides: list,
    })

    await renderCarouselHandler(ref)

    const dones = state.setProgress.mock.calls.map(
      (call) => call[0].progress.done,
    )
    expect(dones).toEqual([...dones].sort((a, b) => a - b))
    expect(dones[0]).toBeGreaterThanOrEqual(3)
  })
})
