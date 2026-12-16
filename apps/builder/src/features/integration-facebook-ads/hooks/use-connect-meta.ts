"use client"

import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import type { FacebookAdsReturnTarget } from "@/features/ads-connect/lib/return-target"
import { connectFacebookAds } from "../actions/connect.action"

/** Starts the Ads-wide Meta connect and returns to `returnTo`; only a member with `ads` gets the buttons that call it. */
export function useConnectMeta(
  workspaceId: string,
  returnTo: FacebookAdsReturnTarget,
) {
  const { execute, isPending } = useAction(
    connectFacebookAds.bind(null, workspaceId),
    {
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )
  return { connect: () => execute(returnTo), isPending }
}
