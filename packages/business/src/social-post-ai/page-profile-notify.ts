import { RealtimeEventType } from "@chatbotx.io/realtime-protocol"
import { queueWorkspaceRealtimeEvent } from "../platform/realtime-broadcast"

/**
 * Tells every open Posts page that a page profile build settled: `ready` or
 * `thin` after a write, `failed` when it ended without one. Call once per
 * settled build, after the write has committed (not per try). Best effort:
 * `queueWorkspaceRealtimeEvent` logs a Redis failure and never rejects.
 */
export const emitPageProfileChanged = async (change: {
  destinationId: string
  status: "failed" | "ready" | "thin"
  workspaceId: string
}): Promise<void> => {
  await queueWorkspaceRealtimeEvent(change.workspaceId, {
    data: { destinationId: change.destinationId, status: change.status },
    eventType: RealtimeEventType.pageProfileChanged,
  })
}
