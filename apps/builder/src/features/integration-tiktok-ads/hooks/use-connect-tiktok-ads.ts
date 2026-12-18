"use client"

import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { connectTiktokAds } from "../actions/connect.action"

/** Starts the TikTok Ads authorization; only a member with `ads` gets the button that calls it. */
export function useConnectTiktokAds(workspaceId: string) {
  const { execute, isPending } = useAction(
    connectTiktokAds.bind(null, workspaceId),
    {
      // Only reached without a platform credential: informational, not an error.
      onSuccess: ({ data }) => {
        if (data) {
          toast.info(data.notYetAvailableMessage)
        }
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )
  return { connect: () => execute(), isPending }
}
