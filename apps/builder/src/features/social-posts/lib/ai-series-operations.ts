import {
  aiSeriesService,
  resolveDestinations,
  resolvePostAiModel,
} from "@chatbotx.io/business"
import type { z } from "zod"
import { assertWorkspaceNotBlocked } from "@/lib/workspace-quota"
import type {
  aiSeriesIdRequest,
  createAiSeriesRequest,
  updateAiSeriesRequest,
} from "../schema"
import type { SocialPostAuthor } from "./social-post-operations"

/** The workspace a call acts in: `ownerId` decides the trial-expired block, `timezone` is the default zone. */
type AiSeriesWorkspace = { id: string; ownerId: string; timezone: string }

const nextRunsOf = (series: { id: string; upcoming: Date[] }) => ({
  id: series.id,
  nextRuns: series.upcoming.map((slot) => slot.toISOString()),
})

/**
 * The AI series operations that need more than the service, shared by the
 * public and the private procedures. Making, changing and resuming a series
 * spends the owner's AI, so a trial-expired or blocked workspace is refused;
 * pausing, ending and the reads go straight to `aiSeriesService` and stay open
 * (invariant 14).
 */
export const aiSeriesOperations = {
  create: async (
    workspace: AiSeriesWorkspace,
    author: SocialPostAuthor,
    input: z.output<typeof createAiSeriesRequest>,
  ) => {
    await assertWorkspaceNotBlocked(workspace.ownerId)
    // A repeated key is answered before anything is resolved, so an identical
    // retry returns the first series even after the pages (a named one renamed
    // or disconnected) or the AI connection changed; the same key with another
    // request (topic, schedule, time zone or named destinations) is a 409.
    const timezone = input.timezone ?? workspace.timezone
    const replay = input.idempotencyKey
      ? await aiSeriesService.replayOf({
          destinations: input.destinations,
          idempotencyKey: input.idempotencyKey,
          language: input.language,
          schedule: input.schedule,
          timezone,
          topic: input.topic,
          workspaceId: workspace.id,
        })
      : null
    if (replay) {
      return nextRunsOf(replay)
    }
    await resolvePostAiModel({ workspaceId: workspace.id })
    const series = await aiSeriesService.create({
      ...author,
      destinationIds: await resolveDestinations({
        destinations: input.destinations,
        workspaceId: workspace.id,
      }),
      idempotencyKey: input.idempotencyKey,
      language: input.language,
      schedule: input.schedule,
      timezone,
      topic: input.topic,
      workspaceId: workspace.id,
    })
    return nextRunsOf(series)
  },

  update: async (
    workspace: AiSeriesWorkspace,
    input: z.output<typeof updateAiSeriesRequest>,
  ) => {
    await assertWorkspaceNotBlocked(workspace.ownerId)
    return await aiSeriesService.update({
      destinationIds: input.destinations
        ? await resolveDestinations({
            destinations: input.destinations,
            workspaceId: workspace.id,
          })
        : undefined,
      id: input.id,
      language: input.language,
      schedule: input.schedule,
      topic: input.topic,
      workspaceId: workspace.id,
    })
  },

  resume: async (
    workspace: AiSeriesWorkspace,
    input: z.output<typeof aiSeriesIdRequest>,
  ) => {
    await assertWorkspaceNotBlocked(workspace.ownerId)
    return await aiSeriesService.resume({
      id: input.id,
      workspaceId: workspace.id,
    })
  },
}
