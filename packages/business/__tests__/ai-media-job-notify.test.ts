import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ queueEvent: vi.fn() }))

vi.mock("../src/platform/realtime-broadcast", () => ({
  queueWorkspaceRealtimeEvent: mocks.queueEvent,
}))

const { emitAiMediaJobChanged } = await import("../src/ai-media-job/notify")

beforeEach(() => {
  vi.resetAllMocks()
})

test("publishes a workspace event with the job id and status only", async () => {
  mocks.queueEvent.mockResolvedValue(undefined)

  await emitAiMediaJobChanged({
    jobId: "j1",
    status: "ready",
    workspaceId: "ws-1",
  })

  expect(mocks.queueEvent).toHaveBeenCalledWith("ws-1", {
    data: { jobId: "j1", status: "ready" },
    eventType: "aiMediaJobChanged",
  })
})
