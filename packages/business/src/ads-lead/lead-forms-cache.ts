import { distributedStore, invalidateCacheByTags } from "@chatbotx.io/redis"
import { getOrRevalidate } from "../swr-cache"

const FORMS_TTL_SECONDS = 5 * 60
const FORMS_STALE_AFTER_SECONDS = 30
// The counter only has to outlive the longest cache entry it guards.
const GENERATION_TTL_SECONDS = 24 * 60 * 60

const scopeOf = (input: { workspaceId: string; integrationId: string }) =>
  `${input.workspaceId}:${input.integrationId}`
const tagOf = (scope: string) => `leadforms:${scope}`
const generationKey = (scope: string) => `leadforms:gen:${scope}`

const currentGeneration = async (scope: string): Promise<number> =>
  (await distributedStore.getNumber(generationKey(scope))) ?? 0

/**
 * The live Graph read of one Page's forms (a list, or one form's detail under `entry`), kept for a
 * few minutes. Every create, archive or test-lead change calls `invalidateLeadForms`, which bumps
 * the Page's version counter, so a read that was in flight is never stored over the change.
 */
export const readCachedLeadForms = <T>(input: {
  workspaceId: string
  integrationId: string
  entry: string
  forceRefresh?: boolean
  fetch: () => Promise<T>
}): Promise<T> => {
  const scope = scopeOf(input)
  return getOrRevalidate({
    key: `leadforms:${input.entry}:${scope}`,
    ttlSeconds: FORMS_TTL_SECONDS,
    staleAfterSeconds: FORMS_STALE_AFTER_SECONDS,
    tags: [tagOf(scope)],
    forceRefresh: input.forceRefresh,
    fetch: input.fetch,
    readGeneration: () => currentGeneration(scope),
  })
}

export const invalidateLeadForms = async (input: {
  workspaceId: string
  integrationId: string
}): Promise<void> => {
  const scope = scopeOf(input)
  const key = generationKey(scope)
  await distributedStore.setNumberIfNotExists(key, 0, GENERATION_TTL_SECONDS)
  await distributedStore.incrementCounter(key, 1, GENERATION_TTL_SECONDS)
  await invalidateCacheByTags([tagOf(scope)])
}
