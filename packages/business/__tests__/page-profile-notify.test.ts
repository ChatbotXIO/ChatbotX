import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ queueEvent: vi.fn() }))

vi.mock("../src/platform/realtime-broadcast", () => ({
  queueWorkspaceRealtimeEvent: mocks.queueEvent,
}))

const { emitPageProfileChanged } = await import(
  "../src/social-post-ai/page-profile-notify"
)

beforeEach(() => {
  vi.resetAllMocks()
})

test("publishes a workspace event with the destination id and the outcome only", async () => {
  mocks.queueEvent.mockResolvedValue(undefined)

  await emitPageProfileChanged({
    destinationId: "d1",
    status: "failed",
    workspaceId: "ws-1",
  })

  expect(mocks.queueEvent).toHaveBeenCalledWith("ws-1", {
    data: { destinationId: "d1", status: "failed" },
    eventType: "pageProfileChanged",
  })
})
