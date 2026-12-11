import {
  RealtimeEventType,
  type SocialPostPlanChangedData,
} from "@chatbotx.io/realtime-protocol"
import { queueWorkspaceRealtimeEvent } from "../platform/realtime-broadcast"

/**
 * Tells every open Posts page that a content plan changed: a line settled, or
 * the plan started drafting, finished or was released. Call after the write
 * has committed. Best effort: `queueWorkspaceRealtimeEvent` logs a Redis
 * failure and never rejects.
 */
export const emitSocialPostPlanChanged = async (change: {
  planId: string
  status: SocialPostPlanChangedData["status"]
  workspaceId: string
}): Promise<void> => {
  await queueWorkspaceRealtimeEvent(change.workspaceId, {
    data: { planId: change.planId, status: change.status },
    eventType: RealtimeEventType.socialPostPlanChanged,
  })
}
