import {
  EMPTY_PAGE_PROFILE_DATA,
  publishDestinationProfileService,
} from "@chatbotx.io/business"
import { pageProfileStatusOf } from "@chatbotx.io/database/partials"
import type { z } from "zod"
import type {
  getPageProfileFields,
  pageProfileResource,
  rebuildPageProfileFields,
  updatePageProfileFields,
} from "../page-profile-schema"

type PageProfile = z.output<typeof pageProfileResource>
type Stored = Awaited<ReturnType<typeof publishDestinationProfileService.get>>

const toResource = (destinationId: string, stored: Stored): PageProfile => ({
  ...(stored?.data ?? EMPTY_PAGE_PROFILE_DATA),
  builtAt: stored?.builtAt ?? null,
  destinationId,
  instructions: stored?.instructions ?? [],
  status: pageProfileStatusOf(stored),
})

const refOf = (workspaceId: string, destinationId: string) => ({
  publishDestinationId: destinationId,
  workspaceId,
})

/**
 * The profile of one destination of the workspace (404 for any other). Read-only:
 * it never queues a build (the seller's rebuild or an explicit AI action does).
 */
export async function getPageProfileFor(
  workspaceId: string,
  request: z.output<typeof getPageProfileFields>,
): Promise<PageProfile> {
  const ref = refOf(workspaceId, request.destinationId)
  await publishDestinationProfileService.assertDestination(ref)
  return toResource(
    request.destinationId,
    await publishDestinationProfileService.get(ref),
  )
}

/** Marks every field that is sent as the seller's own; 404 for a destination of another workspace. */
export async function updatePageProfileFor(
  workspaceId: string,
  request: z.output<typeof updatePageProfileFields>,
): Promise<PageProfile> {
  const stored = await publishDestinationProfileService.update(
    refOf(workspaceId, request.destinationId),
    { ...request.fields, instructions: request.instructions },
  )
  return toResource(request.destinationId, stored)
}

/** Queues a new read of the page; one already waiting or running is that read. */
export async function rebuildPageProfileFor(
  workspaceId: string,
  request: z.output<typeof rebuildPageProfileFields>,
): Promise<{ queued: true }> {
  const ref = refOf(workspaceId, request.destinationId)
  await publishDestinationProfileService.assertDestination(ref)
  await publishDestinationProfileService.rebuild(ref)
  return { queued: true }
}
