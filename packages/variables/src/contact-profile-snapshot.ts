import { contactInboxService } from "@chatbotx.io/business"
import { resolveIntegrationContextFromContactInbox } from "@chatbotx.io/channel-registry/registry"
import { supportsProfileSnapshot } from "@chatbotx.io/database/partials"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { toLogSafeError } from "@chatbotx.io/logger"
import {
  distributedStore,
  invalidateCacheKeys,
  withCache,
} from "@chatbotx.io/redis"
import type { ContactProfileSnapshot } from "@chatbotx.io/sdk"
import { logger } from "./logger"

const PROFILE_SNAPSHOT_CACHE_TTL = 300
const PROFILE_SNAPSHOT_FAILURE_CACHE_TTL = 60

/** A contact inbox's profile facts, live when the channel answered, else stored. */
export type ContactInboxProfileSnapshot = ContactProfileSnapshot & {
  contactInboxId: string
}

/** What the contact-inbox columns captured earlier; null when nothing was. */
export const getStoredProfileSnapshot = (
  contactInbox: ContactInboxModel,
): ContactProfileSnapshot | null => {
  const snapshot: ContactProfileSnapshot = {
    followsBusiness: contactInbox.followsBusiness ?? null,
    businessFollowsContact: contactInbox.businessFollowsContact ?? null,
    accountVerified: contactInbox.accountVerified ?? null,
    followerCount: contactInbox.followerCount ?? null,
    username: contactInbox.sourceUsername ?? null,
  }
  return Object.values(snapshot).every((value) => value === null)
    ? null
    : snapshot
}

const profileSnapshotCacheKey = (contactInboxId: string): string =>
  `profile-snapshot:${contactInboxId}`

const profileSnapshotFailureKey = (contactInboxId: string): string =>
  `profile-snapshot-failed:${contactInboxId}`

/**
 * A fetch failure is remembered for a minute under its own key (`withCache`
 * never stores null), so a rate-limited channel is not called again on every
 * read. It lives apart from the snapshot key so the snapshot value keeps its
 * shape for servers still running an older build. Best-effort: a Redis error
 * only means the channel is tried again.
 */
const hasRecentProfileSnapshotFailure = async (
  contactInboxId: string,
): Promise<boolean> => {
  try {
    return Boolean(
      await distributedStore.get<boolean>(
        profileSnapshotFailureKey(contactInboxId),
      ),
    )
  } catch (err) {
    logger.debug(
      { err, contactInboxId },
      "Profile snapshot failure marker read failed",
    )
    return false
  }
}

const recordProfileSnapshotFailure = async (
  contactInboxId: string,
): Promise<void> => {
  try {
    await distributedStore.put(
      profileSnapshotFailureKey(contactInboxId),
      true,
      PROFILE_SNAPSHOT_FAILURE_CACHE_TTL,
    )
  } catch (err) {
    logger.debug(
      { err, contactInboxId },
      "Profile snapshot failure marker write failed",
    )
  }
}

const profileSnapshotLeaseKey = (contactInboxId: string): string =>
  `profile-snapshot-lease:${contactInboxId}`

/**
 * Covers one provider fetch: the channel client times out at 30 s and retries
 * up to three times, so a minute holds the usual case; a slower call only
 * means a second reader may fetch too once the lease has expired.
 */
const PROFILE_SNAPSHOT_LEASE_TTL = 60

/**
 * Takes the per-contact-inbox fetch lease (`SET NX EX`), so simultaneous
 * cache misses call the channel once instead of once each. True means this
 * caller may fetch: it won the lease, or the lease store errored (best-effort,
 * a Redis error must never block a read, so the fetch just proceeds as it did
 * before leases). False means another caller is already fetching.
 *
 * The lease is never released, it expires. A successful fetch publishes the
 * five-minute cache entry and a failed one records the 60 s failure marker,
 * so a later reader returns before reaching the claim while the lease still
 * matters. Releasing early would only open a window between the release and
 * `withCache` writing the entry, in which another reader starts a fetch.
 */
const claimProfileSnapshotLease = async (
  contactInboxId: string,
): Promise<boolean> => {
  try {
    return await distributedStore.claimKey(
      profileSnapshotLeaseKey(contactInboxId),
      "fetching",
      PROFILE_SNAPSHOT_LEASE_TTL,
    )
  } catch (err) {
    logger.debug({ err, contactInboxId }, "Profile snapshot lease claim failed")
    return true
  }
}

/** One provider fetch, written through to the contact-inbox columns; null when the channel failed. */
const fetchAndPersistProfileSnapshot = async (props: {
  contactInbox: ContactInboxModel
  workspaceId: string
}): Promise<ContactProfileSnapshot | null> => {
  const { contactInbox, workspaceId } = props
  let snapshot: ContactProfileSnapshot
  try {
    const { integration, ctx } =
      await resolveIntegrationContextFromContactInbox({
        workspaceId,
        contactInbox,
      })
    snapshot = await integration.runChannelHandler(
      "contact",
      "getProfileSnapshot",
      { ctx, data: { sourceId: contactInbox.sourceId } },
    )
  } catch (err) {
    logger.warn(
      {
        err: toLogSafeError(err),
        contactInboxId: contactInbox.id,
        sourceId: contactInbox.sourceId,
      },
      "Contact profile snapshot fetch failed",
    )
    await recordProfileSnapshotFailure(contactInbox.id)
    return null
  }

  try {
    await contactInboxService.refreshProfileSnapshot({
      contactInboxId: contactInbox.id,
      inboxId: contactInbox.inboxId,
      snapshot,
    })
  } catch (err) {
    logger.warn(
      { err: toLogSafeError(err), contactInboxId: contactInbox.id },
      "Contact profile snapshot persist failed",
    )
  }
  return snapshot
}

/**
 * Live profile snapshot through the channel's own `getProfileSnapshot` handler
 * (the registry picks the right integration, e.g. Instagram vs
 * Instagram-via-Facebook, so no host/type branching lives here). A successful
 * fetch is written through to the contact-inbox columns the contact filter
 * reads. A failed one is never persisted; it is remembered for a minute (see
 * `recordProfileSnapshotFailure`) and the caller falls back to stored values.
 *
 * `dedupeConcurrentFetches` is only for the bounded contact reads: with it,
 * simultaneous misses share one fetch (the first takes a lease, the others
 * return null at once and use the stored values). System fields and the
 * forced refresh leave it off and fetch exactly as they always did.
 *
 * The entry is deliberately untagged: it expires by TTL, and nothing in the
 * codebase invalidates by integration, so a tag set would only grow (every
 * write adds a member and extends the set's TTL) without ever being read.
 */
export const resolveLiveProfileSnapshot = (props: {
  contactInbox: ContactInboxModel
  workspaceId: string
  dedupeConcurrentFetches?: boolean
}): Promise<ContactProfileSnapshot | null> => {
  const { contactInbox, workspaceId, dedupeConcurrentFetches = false } = props
  return withCache<ContactProfileSnapshot | null>(
    profileSnapshotCacheKey(contactInbox.id),
    async () => {
      if (await hasRecentProfileSnapshotFailure(contactInbox.id)) {
        return null
      }
      if (
        dedupeConcurrentFetches &&
        !(await claimProfileSnapshotLease(contactInbox.id))
      ) {
        return null
      }
      return fetchAndPersistProfileSnapshot({ contactInbox, workspaceId })
    },
    { ttl: PROFILE_SNAPSHOT_CACHE_TTL },
  )
}

/**
 * Forces a fresh profile fetch for a contact inbox, skipping the cached
 * snapshot, and writes it through to the columns the contact filter reads.
 * Used where a stale value changes routing (a flow Condition re-checking
 * "follows business" after the contact followed). Never throws: on a failed
 * fetch the stored columns stay as they are.
 */
export const refreshContactProfileSnapshot = async (props: {
  contactInbox: ContactInboxModel
  workspaceId: string
}): Promise<void> => {
  const { contactInbox, workspaceId } = props
  if (!supportsProfileSnapshot(contactInbox.channel)) {
    return
  }

  try {
    // Each marker is deleted through the store that wrote it, side by side and
    // best-effort: on a Redis failure withCache also falls back to the source.
    await Promise.all([
      invalidateCacheKeys(profileSnapshotCacheKey(contactInbox.id)).catch(
        (err: unknown) => {
          logger.debug(
            { err, contactInboxId: contactInbox.id },
            "Profile snapshot cache invalidation failed",
          )
        },
      ),
      distributedStore
        .delete(profileSnapshotFailureKey(contactInbox.id))
        .catch((err: unknown) => {
          logger.debug(
            { err, contactInboxId: contactInbox.id },
            "Profile snapshot failure marker delete failed",
          )
        }),
    ])
    await resolveLiveProfileSnapshot({
      contactInbox,
      workspaceId,
    })
  } catch (err) {
    logger.warn(
      { err: toLogSafeError(err), contactInboxId: contactInbox.id },
      "Contact profile snapshot refresh failed",
    )
  }
}

/** Resolves to null once `ms` passes; the clock never outlives the race. */
const withinTimeout = async <T>(
  work: Promise<T>,
  ms: number,
): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

const resolveOneProfileSnapshot = async (props: {
  contactInbox: ContactInboxModel
  workspaceId: string
  timeoutMs: number
}): Promise<ContactProfileSnapshot | null> => {
  const { contactInbox, workspaceId, timeoutMs } = props
  const stored = getStoredProfileSnapshot(contactInbox)
  try {
    const live = await withinTimeout(
      resolveLiveProfileSnapshot({
        contactInbox,
        workspaceId,
        dedupeConcurrentFetches: true,
      }),
      timeoutMs,
    )
    // The same rule as the profile system fields: a live answer wins as a
    // whole (its nulls included); the stored columns only stand in for it.
    return live ?? stored
  } catch (err) {
    logger.warn(
      { err: toLogSafeError(err), contactInboxId: contactInbox.id },
      "Contact profile snapshot read failed",
    )
    return stored
  }
}

/**
 * The stored-only counterpart of `resolveContactInboxProfileSnapshots`: the
 * same facts and filtering, read from the contact-inbox columns alone. No
 * channel call, no cache, no query — for first-paint reads that must not wait.
 */
export const getStoredContactInboxProfileSnapshots = (
  contactInboxes: readonly ContactInboxModel[],
): ContactInboxProfileSnapshot[] =>
  contactInboxes.flatMap((contactInbox) => {
    if (!supportsProfileSnapshot(contactInbox.channel)) {
      return []
    }
    const stored = getStoredProfileSnapshot(contactInbox)
    return stored ? [{ ...stored, contactInboxId: contactInbox.id }] : []
  })

/**
 * Profile facts (follows business, follower count, ...) for the contact
 * inboxes whose channel has them, read exactly like the profile system fields:
 * live from the channel (cached for five minutes and written through), else
 * the stored columns. A slow channel is cut off at `timeoutMs` so a contact
 * read never waits on it; the fetch still finishes in the background and
 * warms the cache for the next read. Contact inboxes on other channels, and
 * ones with nothing known, are left out.
 */
export const resolveContactInboxProfileSnapshots = async (props: {
  contactInboxes: readonly ContactInboxModel[]
  workspaceId: string
  timeoutMs: number
}): Promise<ContactInboxProfileSnapshot[]> => {
  const { contactInboxes, workspaceId, timeoutMs } = props
  const resolved = await Promise.all(
    contactInboxes.map(async (contactInbox) => {
      if (!supportsProfileSnapshot(contactInbox.channel)) {
        return null
      }
      const snapshot = await resolveOneProfileSnapshot({
        contactInbox,
        workspaceId,
        timeoutMs,
      })
      return snapshot ? { ...snapshot, contactInboxId: contactInbox.id } : null
    }),
  )
  return resolved.filter(
    (entry): entry is ContactInboxProfileSnapshot => entry !== null,
  )
}
