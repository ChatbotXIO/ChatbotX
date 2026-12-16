import { distributedStore, invalidateCacheByTags } from "@chatbotx.io/redis"

/** Every cache entry for one connection scope (`channel:integrationId`) is tagged with this so a single invalidation call clears all of them, regardless of the exact resource key (e.g. the effective-status batch key varies with the exact sorted ad-id set requested). */
export const messagingAdsCacheTag = (scope: string): string => `msgads:${scope}`

// The generation counter only needs to outlive the longest-lived cache entry
// it guards — refreshed on every bump, so a quiet integration's counter
// simply expires (falls back to generation 0, safe: worst case is one extra
// unguarded refresh cycle, never a correctness issue).
const GENERATION_TTL_SECONDS = 30 * 24 * 60 * 60

const generationKey = (scope: string): string => `msgads:gen:${scope}`

export async function currentMessagingAdsGeneration(
  scope: string,
): Promise<number> {
  return (await distributedStore.getNumber(generationKey(scope))) ?? 0
}

/**
 * Bumps the generation counter for a cache scope (`channel:integrationId`) —
 * call on connect/disconnect and after EVERY mutation (create/retry/publish/
 * pause/delete, v3 correction #8 — `retryDraft` included). A background
 * refresh already in flight re-checks this after its Graph call resolves and
 * discards (does not cache) a result computed against a now-stale
 * generation, so an in-flight refresh can never resurrect data superseded by
 * the invalidation that raced it.
 */
export async function bumpMessagingAdsCacheGeneration(
  scope: string,
): Promise<void> {
  const key = generationKey(scope)
  // Atomic increment (not read-modify-write): two concurrent mutations must
  // each advance the counter, or a refresh racing between them could observe
  // the same generation before and after its Graph call and cache
  // pre-mutation data (Codex impl-review). `incrementCounter` is a no-op when
  // the key is absent, so seed it first (NX — the loser of the seed race is a
  // no-op), then increment atomically.
  await distributedStore.setNumberIfNotExists(key, 0, GENERATION_TTL_SECONDS)
  await distributedStore.incrementCounter(key, 1, GENERATION_TTL_SECONDS)
}

/**
 * Invalidates every cached Graph resource for one connection scope
 * (tag-based — the effective-status batch key varies with the exact sorted
 * ad-id set a given `list()` call requested, so exact keys aren't known at
 * invalidation time) and bumps the scope's generation so a refresh already
 * in flight discards its result instead of resurrecting stale data. Call on
 * connect/disconnect and after EVERY mutation (create/retry/publish/pause/
 * delete — v3 correction #8).
 */
export async function invalidateMessagingAdsCache(
  scope: string,
): Promise<void> {
  await Promise.all([
    bumpMessagingAdsCacheGeneration(scope),
    invalidateCacheByTags([messagingAdsCacheTag(scope)]),
  ])
}
