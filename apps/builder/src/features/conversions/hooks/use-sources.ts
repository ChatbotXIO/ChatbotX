import type { RuleOptionKind } from "@chatbotx.io/business/ads-conversion/rule-options"
import type { AnyAdsConversionRuleTrigger } from "@chatbotx.io/business/ads-conversion/schema"
import type { ImportStatus } from "@chatbotx.io/database/partials"
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import { isImportActive } from "../lib/import-progress"
import {
  type RuleTriggerNames,
  triggerIdChunksOf,
  triggerIdsOf,
} from "../lib/rule-trigger-labels"

/** How often a running import is read again. */
const IMPORT_POLL_MS = 3000
const IMPORTS_PAGE_SIZE = 20

/** What each Auto send rule sent and skipped in the last 30 days. */
export const useRuleStats = () => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.listRuleStats.queryOptions({
      input: { workspaceId },
      enabled: Boolean(workspaceId),
    }),
  )
}

/** The names of the tags, keyword rules and templates the given rules point at (reads of at most the server's id cap each; nothing asked when they name none). */
export const useRuleTriggerLabels = (
  triggers: readonly AnyAdsConversionRuleTrigger[],
) => {
  const workspaceId = useWorkspaceId()
  const chunks = triggerIdChunksOf(triggerIdsOf(triggers)).filter(
    (ids) =>
      ids.tagIds.length + ids.keywordIds.length + ids.templateIds.length > 0,
  )
  return useQueries({
    queries: chunks.map((ids) =>
      orpc.conversionsAPI.getRuleTriggerLabels.queryOptions({
        input: { workspaceId, ...ids },
        enabled: Boolean(workspaceId),
        placeholderData: keepPreviousData,
      }),
    ),
    combine: (results): { data: RuleTriggerNames | undefined } => ({
      data: results.some(({ data }) => data)
        ? {
            tags: results.flatMap(({ data }) => data?.tags ?? []),
            keywords: results.flatMap(({ data }) => data?.keywords ?? []),
            templates: results.flatMap(({ data }) => data?.templates ?? []),
          }
        : undefined,
    }),
  })
}

/** One page of what a rule trigger can be picked from, for what the member typed. */
export const useRuleOptions = (
  input: {
    kind: RuleOptionKind
    search: string
    template?: { channel: "whatsapp" | "messenger"; integrationId: string }
  },
  enabled: boolean,
) => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.searchRuleOptions.queryOptions({
      input: {
        workspaceId,
        kind: input.kind,
        search: input.search || undefined,
        template: input.template,
      },
      enabled: Boolean(workspaceId) && enabled,
      placeholderData: keepPreviousData,
    }),
  )
}

/** The workspace's order de-dup choice. */
export const useConversionSettings = () => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.getSettings.queryOptions({
      input: { workspaceId },
      enabled: Boolean(workspaceId),
    }),
  )
}

/** Past imports (of one status, or all), newest first; while one is running the list is read again every few seconds. */
export const useConversionImports = (page: number, status?: ImportStatus) => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.listImports.queryOptions({
      input: { workspaceId, page, perPage: IMPORTS_PAGE_SIZE, status },
      enabled: Boolean(workspaceId),
      refetchInterval: (query) =>
        query.state.data?.data.some(({ status }) => isImportActive(status))
          ? IMPORT_POLL_MS
          : false,
    }),
  )
}

/**
 * The imports that have not ended, whatever page the list shows: what the wizard
 * tells a busy destination or workspace from. At most the workspace limit of them
 * exist, so one page of each status holds all of them.
 */
export const useActiveConversionImports = () => {
  const pending = useConversionImports(1, "pending")
  const processing = useConversionImports(1, "processing")
  return {
    imports: [...(pending.data?.data ?? []), ...(processing.data?.data ?? [])],
    isPending: pending.isPending || processing.isPending,
  }
}

/** One import with its counts and error sample; read again while it is running. */
export const useConversionImport = (importId: string | null) => {
  const workspaceId = useWorkspaceId()
  return useQuery(
    orpc.conversionsAPI.getImport.queryOptions({
      input: { workspaceId, id: importId ?? "" },
      enabled: Boolean(workspaceId && importId),
      refetchInterval: (query) =>
        query.state.data && isImportActive(query.state.data.status)
          ? IMPORT_POLL_MS
          : false,
    }),
  )
}
