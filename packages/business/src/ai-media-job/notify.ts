import type { AiMediaJobStatus } from "@chatbotx.io/database/partials"
import { RealtimeEventType } from "@chatbotx.io/realtime-protocol"
import { queueWorkspaceRealtimeEvent } from "../platform/realtime-broadcast"

/**
 * Tells every open Posts page that a media job changed: its status, or a step
 * of a running one. Call after the write has committed.
 * Best effort: a Redis failure is logged and never reaches the write.
 */
export const emitAiMediaJobChanged = async (change: {
  jobId: string
  status: AiMediaJobStatus
  workspaceId: string
}): Promise<void> => {
  await queueWorkspaceRealtimeEvent(change.workspaceId, {
    data: { jobId: change.jobId, status: change.status },
    eventType: RealtimeEventType.aiMediaJobChanged,
  })
}
