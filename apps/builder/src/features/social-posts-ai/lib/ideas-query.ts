import { orpc } from "@/lib/orpc/query"

/**
 * Ideas cost one AI call, so they are kept for an hour (the server replays an
 * identical call for 10 minutes per member). Every screen that shows them asks
 * through `ideasQueryOptions`, so they share one client cache entry.
 */
const IDEAS_KEPT_MS = 60 * 60 * 1000

type IdeasInput = NonNullable<
  Parameters<
    typeof orpc.socialPostsAiAPIs.privateSuggestIdeasAPI.queryOptions
  >[0]
>["input"]

export const ideasQueryOptions = (props: {
  enabled: boolean
  input: IdeasInput
}) =>
  orpc.socialPostsAiAPIs.privateSuggestIdeasAPI.queryOptions({
    enabled: props.enabled,
    gcTime: IDEAS_KEPT_MS,
    input: props.input,
    retry: false,
    // Only a press asks (a new input: a new key). `static` is never refetched,
    // not even by `invalidateQueries()` (the realtime resync), a reconnect or a
    // focus, so ideas are never paid for, or changed, without a press.
    staleTime: "static",
  })
