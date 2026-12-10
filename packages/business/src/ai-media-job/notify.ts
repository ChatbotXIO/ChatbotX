import type { AiMediaJobStatus } from "@chatbotx.io/database/partials"
import { RealtimeEventType } from "@chatbotx.io/realtime-protocol"
import { queueWorkspaceRealtimeEvent } from "../platform/realtime-broadcast"

/**
 * Tells every open Posts page that a media job changed status. Call once per
 * status change, after the write has committed (not per progress step).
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
