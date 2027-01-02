import type { ChannelType } from "@chatbotx.io/database/partials"
import {
  type InboxSourceIdentity,
  inboxRepository,
} from "@chatbotx.io/database/repositories"
import type { z } from "zod"
import { ConversionsRequestError } from "../conversions/errors"
import type { WholeLocalDays } from "./time-buckets"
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

/**
 * The instant the counted part of a range starts: the latest of the range's
 * start, the marker (`since`) and the retention cutoff, or null when nothing
 * of the range is counted (no marker yet, or it is after the range's end).
 * A range that starts before the marker is counted from the marker, never
 * blanked (`coverageOf` keeps the all-or-nothing answer for the time report).
 */
export const countedStartOf = (
  since: Date | null,
  days: Pick<WholeLocalDays, "from" | "to">,
  retentionCutoff: Date,
): Date | null => {
  if (since === null) {
    return null
  }
  const start = new Date(
    Math.max(days.from.getTime(), since.getTime(), retentionCutoff.getTime()),
  )
  return start < days.to ? start : null
}

/**
 * The ids must all be inboxes of the workspace, on any channel, or, with
 * `channel`, of that channel (the fact filter would silently count nothing
 * for an inbox off it). Returns the inboxes read.
 */
export const assertWorkspaceInboxes = async (
  workspaceId: string,
  inboxIds: string[],
  channel?: ChannelType,
): Promise<InboxSourceIdentity[]> => {
  const found = await inboxRepository.listIdentitiesByIds({
    workspaceId,
    ids: inboxIds,
  })
  if (
    found.length !== inboxIds.length ||
    (channel !== undefined && found.some((inbox) => inbox.channel !== channel))
  ) {
    throw new ConversionsRequestError("invalidInboxIds")
  }
  return found
}

/**
 * The channels whose inbox is one ad identity: the id the ads of that account
 * run from (`Inbox.sourceId`, a Messenger inbox's Facebook Page id). Instagram
 * stays facts-only until its ad identity is verified.
 */
export const AD_PAGE_IDENTITY_CHANNELS: ReadonlySet<ChannelType> = new Set([
  "messenger",
])

const hasPageIdentity = (channel: string): boolean =>
  [...AD_PAGE_IDENTITY_CHANNELS].some(
    (identityChannel) => identityChannel === channel,
  )

/**
 * The Page ids a narrowed report also lists the ads of: those of the
 * `inboxes` read by `assertWorkspaceInboxes` (when `inboxIds` was given),
 * else of every inbox of `channel` in the workspace (one read); only
 * channels in `AD_PAGE_IDENTITY_CHANNELS` have one. Duplicates collapse.
 */
export const adPageIdsOf = async (input: {
  workspaceId: string
  channel: ChannelType | undefined
  inboxes: readonly InboxSourceIdentity[] | undefined
}): Promise<ReadonlySet<string>> => {
  const { workspaceId, channel } = input
  const inboxes =
    input.inboxes ??
    (channel !== undefined && AD_PAGE_IDENTITY_CHANNELS.has(channel)
      ? await inboxRepository.listIdentitiesByChannel({ workspaceId, channel })
      : [])
  return new Set(
    inboxes
      .filter((inbox) => hasPageIdentity(inbox.channel))
      .map((inbox) => inbox.sourceId),
  )
}
