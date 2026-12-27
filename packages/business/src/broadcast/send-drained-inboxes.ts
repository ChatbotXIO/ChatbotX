import { cacheConnections } from "@chatbotx.io/redis"

/** How long a broadcast run's drained set lives; every write refreshes it. */
export const BROADCAST_DRAINED_INBOXES_TTL_SECONDS = 60 * 60

/** One run of a broadcast: its id and the epoch (`resumeCount`) it sends under. */
export type BroadcastSendRun = {
  broadcastId: string
  resumeCount: number
}

const drainedInboxesKey = (run: BroadcastSendRun): string =>
  `broadcast-send:${run.broadcastId}:${run.resumeCount}:drained`

/**
 * The inboxes of this broadcast run that had no pending recipient left, so a
 * tick can skip reading them. One round trip (SMEMBERS, and the TTL is renewed
 * so the set lives as long as the run is read). A new epoch (stop and resume) has
 * its own key, so it starts empty. Throws on a Redis error: the caller reads
 * every inbox instead.
 */
export const listDrainedInboxIds = async (
  run: BroadcastSendRun,
): Promise<string[]> => {
  const key = drainedInboxesKey(run)
  const client = await cacheConnections.useExisting()
  const replies = await client
    .multi()
    .smembers(key)
    .expire(key, BROADCAST_DRAINED_INBOXES_TTL_SECONDS)
    .exec()
  const [error, members] = replies?.[0] ?? [new Error("No reply"), null]
  if (error) {
    throw error
  }
  return members as string[]
}

/** Remembers inboxes found drained, and refreshes the set's TTL. */
export const markInboxesDrained = async (
  run: BroadcastSendRun,
  inboxIds: readonly string[],
): Promise<void> => {
  if (inboxIds.length === 0) {
    return
  }
  const key = drainedInboxesKey(run)
  const client = await cacheConnections.useExisting()
  await client
    .multi()
    .sadd(key, ...inboxIds)
    .expire(key, BROADCAST_DRAINED_INBOXES_TTL_SECONDS)
    .exec()
}
