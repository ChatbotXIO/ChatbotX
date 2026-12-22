import { Readable } from "node:stream"
import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  assertFfmpegAvailable: vi.fn(),
  fail: vi.fn(),
  findFile: vi.fn(),
  getObject: vi.fn(),
  renderVideo: vi.fn(),
  resolveSpeechModel: vi.fn(),
  save: vi.fn(),
  setProgress: vi.fn(),
  speakScene: vi.fn(),
  track: vi.fn(),
  claimed: undefined as unknown,
  drawPostImage: vi.fn(),
  renderSceneFrame: vi.fn(),
  VoiceFailure: class VoiceFailure extends Error {
    readonly reason: string
    constructor(reason: string) {
      super(reason)
      this.reason = reason
    }
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  aiMediaJobService: { setProgress: state.setProgress },
  mediaLibraryFileService: { findById: state.findFile },
}))
vi.mock("@chatbotx.io/business/dynamic-image/post-frames", () => ({
  renderSceneFrame: state.renderSceneFrame,
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    getObject: state.getObject,
    // The stored object (`getObject` holds its bytes): its size, then a stream of it.
    headObject: async () => ({
      ContentLength: (await state.getObject()).length,
    }),
    getObjectStream: async () => ({
      stream: Readable.from([await state.getObject()]),
    }),
  },
}))
vi.mock("../src/post-studio/draw-post-image", () => ({
  drawPostImage: state.drawPostImage,
}))
const env = vi.hoisted(() => ({
  FFMPEG_PATH: "ffmpeg",
  POST_STUDIO_SLIDESHOW_ENABLED: true,
}))
vi.mock("../src/env", () => ({ env }))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("../src/post-studio/save-library-file", () => ({
  saveGeneratedLibraryFile: state.save,
}))
vi.mock("../src/post-studio/video/render-video", () => ({
  assertFfmpegAvailable: state.assertFfmpegAvailable,
  renderVideo: state.renderVideo,
}))
vi.mock("../src/post-studio/video/voice", () => ({
  VOICE_MIME_TYPE: "audio/mpeg",
  resolveSpeechModel: state.resolveSpeechModel,
  speakScene: state.speakScene,
  VoiceFailure: state.VoiceFailure,
}))
// Runs the work with a fake claim: the claim helper has its own tests.
vi.mock("../src/post-studio/run-claimed-media-job", () => ({
  runClaimedAiMediaJob: async (
    _ref: unknown,
    work: (claimed: unknown) => Promise<string[]>,
  ) => await work(state.claimed),
}))

const { renderVideoHandler } = await import(
  "../src/post-studio/handlers/render-video"
)

const ref = { jobId: "job-1", workspaceId: "ws-1" }
const scenes = (n: number, mediaFileId: string | null = "img") =>
  Array.from({ length: n }, (_, i) => ({
    text: `Scene ${i}`,
    mediaFileId: mediaFileId && `${mediaFileId}-${i}`,
  }))
const useJob = (props: {
  input: {
    aspect?: string
    captions?: boolean
    scenes: ReturnType<typeof scenes>
    transitions?: boolean
    voice: boolean
  }
  progress?: Record<string, unknown>
  resultFileIds?: string[]
}) => {
  state.claimed = {
    attempt: 1,
    fail: state.fail,
    job: {
      id: "job-1",
      workspaceId: "ws-1",
      input: {
        aspect: "9:16",
        captions: true,
        kind: "video",
        transitions: true,
        ...props.input,
      },
      progress: props.progress ?? { done: 0, total: props.input.scenes.length },
      resultFileIds: props.resultFileIds ?? [],
    },
    signal: new AbortController().signal,
    track: state.track,
  }
}
const savedVideo = () =>
  state.save.mock.calls.find((call) => call[0].mimeType === "video/mp4")?.[0]
const progressWrites = () => state.setProgress.mock.calls.map((call) => call[0])

beforeEach(() => {
  vi.resetAllMocks()
  env.POST_STUDIO_SLIDESHOW_ENABLED = true
  state.assertFfmpegAvailable.mockResolvedValue(undefined)
  state.findFile.mockImplementation(async ({ id }: { id: string }) => ({
    id,
    aiGenerated: false,
    mimeType: id.startsWith("voice") ? "audio/mpeg" : "image/jpeg",
    path: `p/${id}`,
    size: 100,
    status: "ready",
  }))
  state.renderSceneFrame.mockResolvedValue(Buffer.from("png"))
  state.getObject.mockResolvedValue(Buffer.from("bytes"))
  state.setProgress.mockResolvedValue(true)
  state.renderVideo.mockResolvedValue({ video: Buffer.from("mp4"), seconds: 9 })
  state.resolveSpeechModel.mockResolvedValue({
    speaker: {
      maxChars: null,
      model: "speech",
      provider: "openai",
      voice: "x",
    },
  })
  state.speakScene.mockResolvedValue(Buffer.from("mp3"))
  state.save.mockImplementation(
    async (props: { mimeType: string; name: string }) =>
      props.mimeType === "video/mp4"
        ? "video-1"
        : props.name.replace(".mp3", ""),
  )
})

describe("renderVideoHandler", () => {
  test("a scene without a picture and no image AI fails the job before the voice or the render is paid for", async () => {
    state.drawPostImage.mockResolvedValue({
      errorCode: "imageModelUnavailable",
    })
    useJob({ input: { scenes: scenes(3, null), voice: true } })

    await expect(renderVideoHandler(ref)).resolves.toEqual([])

    expect(state.fail).toHaveBeenCalledWith("imageModelUnavailable", undefined)
    expect(state.drawPostImage).toHaveBeenCalledTimes(1)
    expect(state.speakScene).not.toHaveBeenCalled()
    expect(state.renderVideo).not.toHaveBeenCalled()
  })

  test("a scene without a picture gets an AI image of its own text, and the video is labelled AI", async () => {
    state.drawPostImage.mockResolvedValue({
      bytes: Buffer.from("ai"),
      mimeType: "image/jpeg",
    })
    useJob({
      input: {
        scenes: [
          { text: "Real", mediaFileId: "img-0" },
          { text: "Drawn", mediaFileId: null },
        ],
        voice: false,
      },
    })

    await runHandler()

    expect(state.drawPostImage).toHaveBeenCalledTimes(1)
    expect(state.drawPostImage).toHaveBeenCalledWith(
      expect.objectContaining({
        aspect: "9:16",
        text: "Drawn",
        workspaceId: "ws-1",
      }),
    )
    expect(savedVideo()?.aiGenerated).toBe(true)
    // The drawn picture is saved at once, tracked, and recorded by scene position.
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({ aiGenerated: true, name: "scene-2.jpg" }),
    )
    expect(state.track).toHaveBeenCalledWith("scene-2.jpg")
    expect(progressWrites()[0]).toMatchObject({
      progress: { sceneImageFileIds: [null, "scene-2.jpg"] },
    })
  })

  test("a claim that takes over reuses the recorded scene pictures and draws nothing", async () => {
    useJob({
      input: {
        scenes: [
          { text: "Real", mediaFileId: "img-0" },
          { text: "Drawn", mediaFileId: null },
        ],
        voice: false,
      },
      progress: { done: 1, total: 2, sceneImageFileIds: [null, "scene-2.jpg"] },
    })
    // What the earlier claim saved is a library file made by AI.
    state.findFile.mockImplementation(async ({ id }: { id: string }) => ({
      id,
      aiGenerated: id === "scene-2.jpg",
      mimeType: "image/jpeg",
      path: `p/${id}`,
      size: 100,
      status: "ready",
    }))

    await runHandler()

    expect(state.drawPostImage).not.toHaveBeenCalled()
    expect(savedVideo()?.aiGenerated).toBe(true)
    // The final write keeps the ids, so the files are known until they are cleaned up.
    expect(progressWrites().at(-1)).toMatchObject({
      progress: { sceneImageFileIds: [null, "scene-2.jpg"] },
    })
  })

  test("a recorded picture that is gone is drawn again", async () => {
    state.findFile.mockImplementation(async ({ id }: { id: string }) =>
      id === "scene-2.jpg"
        ? null
        : {
            id,
            aiGenerated: false,
            mimeType: "image/jpeg",
            path: id,
            size: 1,
            status: "ready",
          },
    )
    state.drawPostImage.mockResolvedValue({
      bytes: Buffer.from("ai"),
      mimeType: "image/jpeg",
    })
    useJob({
      input: { scenes: [{ text: "Drawn", mediaFileId: null }], voice: false },
      progress: { done: 0, total: 1, sceneImageFileIds: ["scene-2.jpg"] },
    })

    await runHandler()

    expect(state.drawPostImage).toHaveBeenCalledTimes(1)
  })

  test("the voice-over progress writes keep the scene picture ids", async () => {
    state.drawPostImage.mockResolvedValue({
      bytes: Buffer.from("ai"),
      mimeType: "image/jpeg",
    })
    useJob({
      input: { scenes: [{ text: "Drawn", mediaFileId: null }], voice: true },
    })

    await runHandler()

    expect(
      progressWrites().every(
        (write) => write.progress.sceneImageFileIds?.[0] === "scene-1.jpg",
      ),
    ).toBe(true)
  })

  test("a library picture that cannot be decoded fails before any AI image is drawn", async () => {
    state.renderSceneFrame.mockRejectedValue(new Error("corrupt"))
    useJob({
      input: {
        scenes: [
          { text: "Real", mediaFileId: "img-0" },
          { text: "Drawn", mediaFileId: null },
        ],
        voice: false,
      },
    })

    await renderVideoHandler(ref)

    expect(state.fail).toHaveBeenCalledWith("sceneImageInvalid")
    expect(state.drawPostImage).not.toHaveBeenCalled()
  })

  test("a library picture that cannot be used fails before any image is drawn", async () => {
    state.findFile.mockResolvedValue(null)
    useJob({
      input: {
        scenes: [
          { text: "Drawn", mediaFileId: null },
          { text: "Real", mediaFileId: "img-1" },
        ],
        voice: false,
      },
    })

    await renderVideoHandler(ref)

    expect(state.fail).toHaveBeenCalledWith("sceneImageMissing")
    expect(state.drawPostImage).not.toHaveBeenCalled()
  })

  test("a job queued before POST_STUDIO_SLIDESHOW_ENABLED was turned off fails with videoUnsupportedOnServer and renders nothing", async () => {
    env.POST_STUDIO_SLIDESHOW_ENABLED = false
    useJob({ input: { scenes: scenes(3, null), voice: true } })

    await renderVideoHandler(ref)

    expect(state.fail).toHaveBeenCalledWith("videoUnsupportedOnServer")
    expect(state.assertFfmpegAvailable).not.toHaveBeenCalled()
    expect(state.speakScene).not.toHaveBeenCalled()
    expect(state.drawPostImage).not.toHaveBeenCalled()
  })

  test("a machine without ffmpeg fails with videoUnsupportedOnServer before any speech is paid for", async () => {
    const { VideoRenderError } = await import(
      "../src/post-studio/video/ffmpeg-args"
    )
    state.assertFfmpegAvailable.mockRejectedValue(
      new VideoRenderError("videoUnsupportedOnServer", "no ffmpeg"),
    )
    useJob({ input: { scenes: scenes(3, null), voice: true } })

    await renderVideoHandler(ref)

    expect(state.fail).toHaveBeenCalledWith("videoUnsupportedOnServer")
    expect(state.speakScene).not.toHaveBeenCalled()
    expect(state.drawPostImage).not.toHaveBeenCalled()
  })

  test("a picture that is not an image of the workspace fails the job", async () => {
    state.findFile.mockResolvedValue(null)
    useJob({ input: { scenes: scenes(3), voice: false } })

    await renderVideoHandler(ref)

    expect(state.fail).toHaveBeenCalledWith("sceneImageMissing")
  })

  test("three real photos without voice-over: the video is not labelled AI", async () => {
    useJob({ input: { scenes: scenes(3), voice: false } })

    const result = await runHandler()

    expect(result).toEqual(["video-1"])
    expect(savedVideo()).toMatchObject({
      aiGenerated: false,
      mimeType: "video/mp4",
    })
    expect(state.speakScene).not.toHaveBeenCalled()
  })

  test("the chosen shape, fades and captions reach the frames and the render", async () => {
    useJob({
      input: {
        aspect: "1:1",
        captions: true,
        scenes: scenes(3),
        transitions: false,
        voice: false,
      },
    })

    await runHandler()

    expect(state.renderVideo).toHaveBeenCalledWith(
      expect.objectContaining({ aspect: "1:1", transitions: false }),
    )
    expect(state.renderSceneFrame).toHaveBeenCalledWith(
      expect.objectContaining({ aspect: "1:1" }),
    )
  })

  test("captions off draw the pictures without the sentence", async () => {
    useJob({
      input: { captions: false, scenes: scenes(3), voice: false },
    })

    await runHandler()

    expect(state.renderSceneFrame).toHaveBeenCalledWith(
      expect.objectContaining({ caption: false }),
    )
    expect(state.renderSceneFrame).not.toHaveBeenCalledWith(
      expect.objectContaining({ caption: true }),
    )
  })

  test("one scene that is an AI image labels the video AI", async () => {
    state.findFile.mockImplementation(async ({ id }: { id: string }) => ({
      id,
      aiGenerated: id === "img-1",
      mimeType: "image/png",
      path: `p/${id}`,
      size: 100,
      status: "ready",
    }))
    useJob({ input: { scenes: scenes(3), voice: false } })

    await runHandler()

    expect(savedVideo()?.aiGenerated).toBe(true)
  })

  test("an AI voice-over labels the video AI, and each scene's speech is saved before the render", async () => {
    useJob({ input: { scenes: scenes(3), voice: true } })

    await runHandler()

    expect(savedVideo()?.aiGenerated).toBe(true)
    expect(state.speakScene).toHaveBeenCalledTimes(3)
    expect(
      progressWrites()
        .slice(0, 3)
        .map((w) => w.resultFileIds),
    ).toEqual([
      ["voice-1"],
      ["voice-1", "voice-2"],
      ["voice-1", "voice-2", "voice-3"],
    ])
    expect(state.track).toHaveBeenCalledWith("voice-3")
    expect(state.save.mock.invocationCallOrder[2]).toBeLessThan(
      state.renderVideo.mock.invocationCallOrder[0],
    )
  })

  test("scene N is uploaded and recorded before scene N+1 is spoken", async () => {
    useJob({ input: { scenes: scenes(3), voice: true } })

    await runHandler()

    const spoken = state.speakScene.mock.invocationCallOrder
    const saved = state.save.mock.invocationCallOrder
    const recorded = state.setProgress.mock.invocationCallOrder
    for (const next of [1, 2]) {
      expect(saved[next - 1]).toBeLessThan(spoken[next])
      expect(recorded[next - 1]).toBeLessThan(spoken[next])
    }
  })

  test("the job's speech snapshot is what the speaker is resolved from", async () => {
    const speech = { model: "eleven_v3", provider: "elevenlabs", voice: "v1" }
    useJob({
      input: { scenes: scenes(3), speech, voice: true },
    })

    await runHandler()

    expect(state.resolveSpeechModel).toHaveBeenCalledWith("ws-1", speech)
  })

  test("the reported progress never goes back below what an earlier claim wrote", async () => {
    useJob({
      input: { scenes: scenes(3), voice: true },
      progress: { done: 3, total: 3 },
      resultFileIds: ["voice-a", "voice-b", "voice-c"],
    })

    await runHandler()

    const dones = progressWrites().map((write) => write.progress.done)
    expect(dones.every((done) => done >= 3)).toBe(true)
  })

  test("a run taken over after a lost worker reuses the speech already saved", async () => {
    useJob({
      input: { scenes: scenes(3), voice: true },
      resultFileIds: ["voice-a", "voice-b"],
    })

    await runHandler()

    expect(state.speakScene).toHaveBeenCalledTimes(1)
    expect(state.track).toHaveBeenCalledWith("voice-a")
    expect(progressWrites().at(-2)?.resultFileIds).toEqual([
      "voice-a",
      "voice-b",
      "voice-3",
    ])
  })

  test("a re-run keeps the voice-overs it has not reached yet on the row", async () => {
    useJob({
      input: { scenes: scenes(3), voice: true },
      resultFileIds: ["voice-a", "voice-b", "voice-c"],
    })

    await runHandler()

    expect(progressWrites()[0].resultFileIds).toEqual([
      "voice-a",
      "voice-b",
      "voice-c",
    ])
  })

  test("speech failing on one scene renders the whole video silent, not labelled AI, with the reason", async () => {
    state.speakScene
      .mockResolvedValueOnce(Buffer.from("mp3"))
      .mockRejectedValueOnce(new state.VoiceFailure("voiceQuotaExceeded"))
    useJob({ input: { scenes: scenes(3), voice: true } })

    await runHandler()

    const rendered = state.renderVideo.mock.calls[0][0].scenes
    expect(
      rendered.every((scene: { audio: unknown }) => scene.audio === null),
    ).toBe(true)
    expect(progressWrites().at(-1)).toMatchObject({
      progress: { done: 3, total: 3, voiceSkippedReason: "voiceQuotaExceeded" },
      resultFileIds: [],
    })
    expect(savedVideo()?.aiGenerated).toBe(false)
  })

  test("a failure that is not a known one is voiceFailed", async () => {
    state.speakScene.mockRejectedValueOnce(new Error("boom"))
    useJob({ input: { scenes: scenes(3), voice: true } })

    await runHandler()

    expect(progressWrites().at(-1)?.progress.voiceSkippedReason).toBe(
      "voiceFailed",
    )
  })

  test("no voice provider: silent video with the reason, nothing spoken", async () => {
    state.resolveSpeechModel.mockResolvedValue({ reason: "voiceNotConnected" })
    useJob({ input: { scenes: scenes(3), voice: true } })

    await runHandler()

    expect(state.speakScene).not.toHaveBeenCalled()
    expect(progressWrites().at(-1)?.progress.voiceSkippedReason).toBe(
      "voiceNotConnected",
    )
  })

  test("a sentence longer than the model takes is refused before anything is spoken", async () => {
    state.resolveSpeechModel.mockResolvedValue({
      speaker: {
        maxChars: 5,
        model: "speech",
        provider: "elevenlabs",
        voice: "v",
      },
    })
    useJob({ input: { scenes: scenes(3), voice: true } })

    await runHandler()

    expect(state.speakScene).not.toHaveBeenCalled()
    expect(progressWrites().at(-1)?.progress.voiceSkippedReason).toBe(
      "voiceTextTooLong",
    )
  })

  test("a claim that takes over a job already skipped keeps the reason and speaks nothing", async () => {
    useJob({
      input: { scenes: scenes(3), voice: true },
      progress: { done: 3, total: 3, voiceSkippedReason: "voiceNotFound" },
    })

    await runHandler()

    expect(state.resolveSpeechModel).not.toHaveBeenCalled()
    expect(progressWrites().at(-1)?.progress.voiceSkippedReason).toBe(
      "voiceNotFound",
    )
  })

  test("a render that fails settles the job with its code and saves nothing", async () => {
    const { VideoRenderError } = await import(
      "../src/post-studio/video/ffmpeg-args"
    )
    state.renderVideo.mockRejectedValue(
      new VideoRenderError("videoTooLong", "long"),
    )
    useJob({ input: { scenes: scenes(3), voice: false } })

    const result = await runHandler()

    expect(result).toEqual([])
    expect(state.fail).toHaveBeenCalledWith("videoTooLong")
    expect(savedVideo()).toBeUndefined()
  })
})

async function runHandler(): Promise<string[]> {
  // The mocked claim helper returns the work's result.
  return (await renderVideoHandler(ref)) as unknown as string[]
}
