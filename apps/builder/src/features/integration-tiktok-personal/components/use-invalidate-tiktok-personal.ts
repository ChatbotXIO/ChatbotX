import { useQueryClient } from "@tanstack/react-query"
import { useCallback } from "react"
import { orpc } from "@/lib/orpc/query"

/** Call after anything that adds, renews or removes a TikTok personal account. */
export const useInvalidateTiktokPersonal = () => {
  const queryClient = useQueryClient()
  return useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: orpc.tiktokPersonalAPI.list.key(),
      }),
    [queryClient],
  )
}
