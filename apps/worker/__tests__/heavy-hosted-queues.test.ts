import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  mediaNormalizeInCore: true,
  postStudioInCore: true,
  runWorker: vi.fn(),
  startMediaNormalizeWorker: vi.fn(),
  startPostStudioWorker: vi.fn(),
}))

vi.mock("../src/env", () => ({
  env: {
    get MEDIA_NORMALIZE_IN_CORE() {
      return state.mediaNormalizeInCore
    },
    get POST_STUDIO_IN_CORE() {
      return state.postStudioInCore
    },
  },
}))
vi.mock("../src/lib/shutdown", () => ({ runWorker: state.runWorker }))
vi.mock("../src/media-normalize/start", () => ({
  startMediaNormalizeWorker: state.startMediaNormalizeWorker,
}))
vi.mock("../src/post-studio/start", () => ({
  startPostStudioWorker: state.startPostStudioWorker,
}))

const { startHostedQueues } = await import("../src/heavy/hosted-queues")

const started = () => state.runWorker.mock.calls.map(([name]) => name)

describe("startHostedQueues", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("starts each hosted queue once when its flag is on", () => {
    state.mediaNormalizeInCore = true
    state.postStudioInCore = true

    startHostedQueues()

    expect(state.runWorker).toHaveBeenCalledWith(
      "media-normalize",
      state.startMediaNormalizeWorker,
    )
    expect(state.runWorker).toHaveBeenCalledWith(
      "post-studio",
      state.startPostStudioWorker,
    )
    expect(state.runWorker).toHaveBeenCalledTimes(2)
  })

  // `worker all` and a dedicated server set a flag false: a second consumer
  // would run twice the jobs at once.
  test.each([
    { media: false, post: true, expected: ["post-studio"] },
    { media: true, post: false, expected: ["media-normalize"] },
    { media: false, post: false, expected: [] },
  ])("media normalize $media, post studio $post: starts $expected", ({
    expected,
    media,
    post,
  }) => {
    state.mediaNormalizeInCore = media
    state.postStudioInCore = post

    startHostedQueues()

    expect(started()).toEqual(expected)
  })
})
