import { describe, expect, test, vi } from "vitest"

vi.mock("../src/lib/create-queue-worker", () => ({
  createQueueWorker: vi.fn(),
  logJobFailed: vi.fn(),
}))
vi.mock("../src/env", () => ({
  env: { POST_STUDIO_WORKER_CONCURRENCY: 1 },
}))

const { registeredMediaUrlImporter } = await import("@chatbotx.io/business")
const { startPostStudioWorker } = await import("../src/post-studio/start")

describe("the post studio worker can import a picture from a URL", () => {
  test("starting it registers the media importer, so a series run imports its product picture instead of drawing one", () => {
    expect(registeredMediaUrlImporter()).toBeNull()

    startPostStudioWorker()

    expect(registeredMediaUrlImporter()).toBeTypeOf("function")
  })
})
