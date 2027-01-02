"use client"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

export function useIntelligenceSettings(workspaceId: string) {
  return useQuery(
    orpc.conversationIntelligenceAPI.getSettings.queryOptions({
      input: { workspaceId },
    }),
  )
}
export function useInvalidateIntelligence(
  workspaceId: string,
  conversationId?: string,
) {
  const client = useQueryClient()
  const api = orpc.conversationIntelligenceAPI
  return async (throwOnError = false) => {
    const input = { workspaceId, id: conversationId }
    const keys = conversationId
      ? [
          api.get.key({ input }),
          api.getIssue.key({ input: { workspaceId } }),
          api.listIssues.key({ input: { workspaceId } }),
          api.listIssueEvents.key({ input: { workspaceId } }),
          api.listHistory.key({ input }),
          api.listVersions.key({ input }),
          api.getReports.key({ input: { workspaceId } }),
          api.listFindings.key({ input: { workspaceId } }),
        ]
      : [
          api.getSettings.key({ input: { workspaceId } }),
          api.get.key({ input: { workspaceId } }),
          api.listModels.key({ input: { workspaceId } }),
          api.getCapabilities.key({ input: { workspaceId } }),
        ]
    await Promise.all(
      keys.map((queryKey) =>
        client.invalidateQueries({ queryKey }, { throwOnError }),
      ),
    )
  }
}
