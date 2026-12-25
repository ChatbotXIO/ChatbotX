import { useQuery, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/** The account owner's own Meta app; `null` for anyone who may not see it (a member, a self-hosted install) or while it loads. */
export function useOwnMetaApp(workspaceId: string) {
  const query = useQuery(
    orpc.integrationMessengerAPIs.getOwnMetaAppAPI.queryOptions({
      input: { workspaceId },
      retry: false,
    }),
  )
  return { app: query.data?.app ?? null }
}

/** Reloads the own Meta app after it was saved. */
export function useInvalidateOwnMetaApp() {
  const queryClient = useQueryClient()
  return () =>
    queryClient.invalidateQueries({
      queryKey: orpc.integrationMessengerAPIs.getOwnMetaAppAPI.key(),
    })
}
