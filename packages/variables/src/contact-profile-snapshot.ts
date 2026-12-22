import { contactInboxService } from "@chatbotx.io/business"
import { resolveIntegrationContextFromContactInbox } from "@chatbotx.io/channel-registry/registry"
import {
  supportsLiveProfileSnapshot,
  supportsProfileSnapshot,
} from "@chatbotx.io/database/partials"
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

export const recordProfileSnapshotFailure = async (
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

/** A later successful store makes an earlier failure stale. Best-effort. */
const clearProfileSnapshotFailure = async (
  contactInboxId: string,
): Promise<void> => {
  try {
    await distributedStore.delete(profileSnapshotFailureKey(contactInboxId))
  } catch (err) {
    logger.warn(
      { err, contactInboxId },
      "Profile snapshot failure marker clear failed",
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
 * Claims one fetch lease; Redis errors fail open.
 * Let it expire: early release can race with cache publication.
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

/**
 * Writes fetched facts and returns the values now stored (a field the provider
 * left null keeps its stored value, and an event newer than `observedAt` keeps
 * its follow state; a row that is gone is a failure, never the pre-fetch row).
 * A failed write sets the failure marker, so a caller that
 * loses the lease right after does not report a refresh that never stored.
 */
const persistProfileSnapshot = async (props: {
  contactInbox: ContactInboxModel
  snapshot: ContactProfileSnapshot
  observedAt: Date
}): Promise<ContactProfileSnapshot> => {
  const { contactInbox, snapshot, observedAt } = props
  try {
    const stored = await contactInboxService.refreshProfileSnapshot({
      contactInboxId: contactInbox.id,
      inboxId: contactInbox.inboxId,
      snapshot,
      observedAt,
    })
    if (!stored) {
      throw new Error("The contact inbox no longer exists")
    }
    await clearProfileSnapshotFailure(contactInbox.id)
    return stored
  } catch (err) {
    logger.warn(
      { err: toLogSafeError(err), contactInboxId: contactInbox.id },
      "Contact profile snapshot persist failed",
    )
    await recordProfileSnapshotFailure(contactInbox.id)
    throw err
  }
}

/**
 * One provider fetch, written through to the contact-inbox columns; null when
 * the channel failed. The stored values are returned (see
 * `persistProfileSnapshot`). A failed write is logged and the fetched facts
 * still returned, unless `throwOnPersistFailure`: the explicit refresh must not
 * say "updated" for facts it could not store.
 */
const fetchAndPersistProfileSnapshot = async (props: {
  contactInbox: ContactInboxModel
  workspaceId: string
  throwOnPersistFailure: boolean
}): Promise<ContactProfileSnapshot | null> => {
  const { contactInbox, workspaceId, throwOnPersistFailure } = props
  // Taken before the request: an event that lands while it is in flight is newer.
  const observedAt = new Date()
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
    return await persistProfileSnapshot({ contactInbox, snapshot, observedAt })
  } catch (err) {
    if (throwOnPersistFailure) {
      throw err
    }
    return snapshot
  }
}

/**
 * Cached, write-through provider snapshot; failures are remembered briefly.
 * Optional deduplication returns null to lease losers. Explicit refresh
 * claims its lease separately before calling here.
 * Untagged: entries expire by TTL.
 */
export const resolveLiveProfileSnapshot = (props: {
  contactInbox: ContactInboxModel
  workspaceId: string
  dedupeConcurrentFetches?: boolean
  throwOnPersistFailure?: boolean
}): Promise<ContactProfileSnapshot | null> => {
  const {
    contactInbox,
    workspaceId,
    dedupeConcurrentFetches = false,
    throwOnPersistFailure = false,
  } = props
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
      return fetchAndPersistProfileSnapshot({
        contactInbox,
        workspaceId,
        throwOnPersistFailure,
      })
    },
    { ttl: PROFILE_SNAPSHOT_CACHE_TTL },
  )
}

/** What a forced snapshot refresh did; the caller decides what to tell the member. */
export type ProfileSnapshotRefreshOutcome =
  | { status: "updated"; snapshot: ContactProfileSnapshot }
  /** Another fetch ran within the last minute; these are the facts it stored (none known: null). */
  | { status: "recentlyRefreshed"; snapshot: ContactProfileSnapshot | null }
  | { status: "failed" }
  /** Nothing was refreshed now and no recent refresh is known (or one is still running). */
  | { status: "notRefreshed" }
  | { status: "notSupported" }

/**
 * Forces a fresh profile fetch for a contact inbox, skipping the cached
 * snapshot, and writes it through to the columns the contact filter reads.
 * Used where a stale value changes routing (a flow Condition re-checking
 * "follows business" after the contact followed) and by the explicit profile
 * refresh. Never throws: on a failed fetch the stored columns stay as they are
 * and the outcome says `failed`.
 *
 * `dedupeConcurrentFetches` is for callers a member can repeat (the inbox sync
 * button): the fetch takes the per-contact-inbox lease first. A caller that
 * loses it is within a minute of another fetch, so it neither calls the
 * channel nor clears the failure marker (see `describeRecentProfileSnapshot`
 * for what it reports).
 */
export const refreshContactProfileSnapshot = async (props: {
  contactInbox: ContactInboxModel
  workspaceId: string
  dedupeConcurrentFetches?: boolean
}): Promise<ProfileSnapshotRefreshOutcome> => {
  const { contactInbox, workspaceId, dedupeConcurrentFetches = false } = props
  if (!supportsProfileSnapshot(contactInbox.channel)) {
    return { status: "notSupported" }
  }

  try {
    if (
      dedupeConcurrentFetches &&
      !(await claimProfileSnapshotLease(contactInbox.id))
    ) {
      return await describeRecentProfileSnapshot({
        contactInbox,
        windowMs: PROFILE_SNAPSHOT_LEASE_TTL * 1000,
      })
    }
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
    const snapshot = await resolveLiveProfileSnapshot({
      contactInbox,
      workspaceId,
      throwOnPersistFailure: true,
    })
    return snapshot ? { status: "updated", snapshot } : { status: "failed" }
  } catch (err) {
    logger.warn(
      { err: toLogSafeError(err), contactInboxId: contactInbox.id },
      "Contact profile snapshot refresh failed",
    )
    return { status: "failed" }
  }
}

/**
 * What a caller that did not fetch the facts itself (it lost the lease, or the
 * profile lookup that carries them is cooling down) may truthfully say, with no
 * provider call:
 * - the failure marker is set: `failed`;
 * - the follow state was stored within `windowMs`: `recentlyRefreshed` with the
 *   values stored NOW (re-read, not the row the request started with);
 * - otherwise `notRefreshed`: nothing is known to have refreshed, or the
 *   winner has not finished.
 */
export const describeRecentProfileSnapshot = async (props: {
  contactInbox: ContactInboxModel
  windowMs: number
}): Promise<ProfileSnapshotRefreshOutcome> => {
  const { contactInbox, windowMs } = props
  if (await hasRecentProfileSnapshotFailure(contactInbox.id)) {
    return { status: "failed" }
  }
  const current = await contactInboxService.findByUncached({
    where: { id: contactInbox.id },
  })
  if (!current) {
    return { status: "failed" }
  }
  const storedAt = current.followsBusinessObservedAt?.getTime()
  return storedAt !== undefined && Date.now() - storedAt <= windowMs
    ? {
        status: "recentlyRefreshed",
        snapshot: getStoredProfileSnapshot(current),
      }
    : { status: "notRefreshed" }
}

/**
 * Stores facts a caller already fetched (the explicit refresh asks the profile
 * lookup for them in the same call), so the channel is not called a second
 * time. `observedAt` is when that lookup started. Never throws: a failed write
 * is `failed`, not "updated".
 */
export const storeFetchedProfileSnapshot = async (props: {
  contactInbox: ContactInboxModel
  snapshot: ContactProfileSnapshot
  observedAt: Date
}): Promise<ProfileSnapshotRefreshOutcome> => {
  try {
    return {
      status: "updated",
      snapshot: await persistProfileSnapshot(props),
    }
  } catch {
    return { status: "failed" }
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
 * same facts, read from the contact-inbox columns alone, for every channel
 * that has any. No
 * channel call, no cache, no query — for first-paint reads that must not wait.
 */
export const getStoredContactInboxProfileSnapshots = (
  contactInboxes: readonly ContactInboxModel[],
): ContactInboxProfileSnapshot[] =>
  contactInboxes.flatMap((contactInbox) => {
    const stored = getStoredProfileSnapshot(contactInbox)
    return stored ? [{ ...stored, contactInboxId: contactInbox.id }] : []
  })

/**
 * Profile facts (follows business, follower count, ...) of every contact inbox
 * that has any. A channel that may be read live is read exactly like the
 * profile system fields: live from the channel (cached for five minutes and
 * written through), else the stored columns; a slow channel is cut off at
 * `timeoutMs` so a contact read never waits on it; the fetch still finishes in
 * the background and warms the cache for the next read. Every other channel
 * returns the stored columns (kept fresh by its webhooks and explicit
 * refresh). Contact inboxes with nothing known are left out.
 */
export const resolveContactInboxProfileSnapshots = async (props: {
  contactInboxes: readonly ContactInboxModel[]
  workspaceId: string
  timeoutMs: number
}): Promise<ContactInboxProfileSnapshot[]> => {
  const { contactInboxes, workspaceId, timeoutMs } = props
  const resolved = await Promise.all(
    contactInboxes.map(async (contactInbox) => {
      const snapshot = supportsLiveProfileSnapshot(contactInbox.channel)
        ? await resolveOneProfileSnapshot({
            contactInbox,
            workspaceId,
            timeoutMs,
          })
        : getStoredProfileSnapshot(contactInbox)
      return snapshot ? { ...snapshot, contactInboxId: contactInbox.id } : null
    }),
  )
  return resolved.filter(
    (entry): entry is ContactInboxProfileSnapshot => entry !== null,
  )
}
