import { inboxRepository } from "@chatbotx.io/database/repositories"
import type { z } from "zod"
import { ConversionsRequestError } from "../conversions/errors"
import type { coverageSchema } from "./time-report-schema"

export type Coverage = z.infer<ReturnType<typeof coverageSchema>>

/**
 * Whether a period starting at `start` lies fully inside the counted time that
 * began at `since`; nothing older than the retention cutoff is kept, so it is
 * not counted either.
 */
export const coverageOf = (
  since: Date | null,
  start: Date,
  retentionCutoff: Date,
): Coverage => ({
  countedSince: since?.toISOString() ?? null,
  complete:
    since !== null &&
    start >= new Date(Math.max(since.getTime(), retentionCutoff.getTime())),
})

/** The ids must all be inboxes of the workspace, on any channel. */
export const assertWorkspaceInboxes = async (
  workspaceId: string,
  inboxIds: string[],
): Promise<void> => {
  const found = await inboxRepository.listIdentitiesByIds({
    workspaceId,
    ids: inboxIds,
  })
  if (found.length !== inboxIds.length) {
    throw new ConversionsRequestError("invalidInboxIds")
  }
}
