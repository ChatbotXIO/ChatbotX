import { aiMediaJobService } from "@chatbotx.io/business"
import type { z } from "zod"
import { assertWorkspaceNotBlocked } from "@/lib/workspace-quota"
import type { createMediaRequest } from "../schema"

type CreateMediaRequest = z.output<typeof createMediaRequest>

/**
 * Queues an AI image or video. The public API and the composer both call this.
 * Refused in a trial-expired workspace (it spends the workspace's AI key);
 * reading and canceling a job stay allowed (invariant 14).
 */
export async function createMedia(props: {
  /** The member, or null for an API token (no user to attribute the job to). */
  actorId: string | null
  /** Who is asking, for the repeat check: `user:<id>` or `token:<id>`. */
  caller: string
  request: CreateMediaRequest
  workspace: { id: string; ownerId: string }
}): Promise<{ id: string }> {
  await assertWorkspaceNotBlocked(props.workspace.ownerId)
  return await aiMediaJobService.create({
    ...props.request,
    actorId: props.actorId,
    caller: props.caller,
    workspaceId: props.workspace.id,
  })
}
