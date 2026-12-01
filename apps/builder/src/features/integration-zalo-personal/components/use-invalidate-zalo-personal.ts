import { useQueryClient } from "@tanstack/react-query"
import { useCallback } from "react"
import { orpc } from "@/lib/orpc/query"

/** Call after anything that adds, renews or removes a Zalo personal account. */
export const useInvalidateZaloPersonal = () => {
  const queryClient = useQueryClient()
  return useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: orpc.zaloPersonalAPI.list.key(),
      }),
    [queryClient],
  )
}
