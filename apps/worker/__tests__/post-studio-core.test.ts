import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  inCore: true,
  runWorker: vi.fn(),
  startPostStudioWorker: vi.fn(),
}))

vi.mock("../src/env", () => ({
  env: {
    get POST_STUDIO_IN_CORE() {
      return state.inCore
    },
  },
}))
vi.mock("../src/lib/shutdown", () => ({ runWorker: state.runWorker }))
vi.mock("../src/post-studio/start", () => ({
  startPostStudioWorker: state.startPostStudioWorker,
}))
// The other consumers start themselves on import; none is needed here.
vi.mock("../src/ai-agent/worker", () => ({}))
vi.mock("../src/chat/worker", () => ({}))
vi.mock("../src/default/worker", () => ({}))
vi.mock("../src/events/worker", () => ({}))
vi.mock("../src/heavy/worker", () => ({}))
vi.mock("../src/integration/worker", () => ({}))
vi.mock("../src/low/worker", () => ({}))
vi.mock("../src/marketing-message/worker", () => ({}))
vi.mock("../src/notification/worker", () => ({}))
vi.mock("../src/trigger/worker", () => ({}))
vi.mock("../src/webhook/worker", () => ({}))

describe("core.ts and the post studio worker", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    state.inCore = true
  })

  test("POST_STUDIO_IN_CORE=false: core creates no consumer for the queue", async () => {
    state.inCore = false

    await import("../src/core")

    expect(state.runWorker).not.toHaveBeenCalledWith(
      "post-studio",
      expect.anything(),
    )
  })

  test("POST_STUDIO_IN_CORE=true: core starts it", async () => {
    state.inCore = true

    await import("../src/core")

    expect(state.runWorker).toHaveBeenCalledWith(
      "post-studio",
      state.startPostStudioWorker,
    )
  })
})
