"use client"

import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import type { LeadConnectorStatus } from "../schema"

type LeadConnectorStatusState = LeadConnectorStatus & {
  /** Until `loaded`, `available` and `connection` say nothing about the account. */
  loadState: "loading" | "failed" | "loaded"
}

/**
 * The integration as the flow editor shows it. Until the status is known the
 * integration is not offered. Its name is empty while loading and a neutral word
 * after a failure, never the default name: a reseller may have replaced that,
 * and their customers must not see it. A working connection is trusted for a
 * minute; anything else is read again on return, since the member may come back
 * from connecting it.
 */
export const useLeadConnectorStatus = (): LeadConnectorStatusState => {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const { data, isError } = useQuery({
    ...orpc.leadConnectorAPI.getStatus.queryOptions({
      input: { workspaceId: workspaceId ?? "" },
    }),
    enabled: Boolean(workspaceId),
    staleTime: ({ state }) =>
      state.data?.connection === "connected" ? 60_000 : 0,
  })
  const neutralName = t("leadConnector.neutralName")

  return useMemo(() => {
    if (data) {
      return { ...data, loadState: "loaded" }
    }
    return {
      name: isError ? neutralName : "",
      available: false,
      connection: "none",
      loadState: isError ? "failed" : "loading",
    }
  }, [data, isError, neutralName])
}
