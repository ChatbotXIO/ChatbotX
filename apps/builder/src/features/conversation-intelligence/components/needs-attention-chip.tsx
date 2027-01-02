"use client"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import type { PanelProps } from "@/features/conversations/components/filters/filter-rows"
import { ToolbarButton } from "@/features/conversations/components/filters/toolbar-button"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import { AiInsightsIcon } from "./ai-insights-icon"

/**
 * The Needs Attention icon of the conversation filter toolbar: toggles the
 * needsAttention filter.
 */
export function NeedsAttentionChip({ filters, onChange }: PanelProps) {
  const t = useTranslations("conversationIntelligence")
  const workspaceId = useWorkspaceId()
  const settings = useQuery(
    orpc.conversationIntelligenceAPI.getSettings.queryOptions({
      input: { workspaceId },
      staleTime: 5 * 60_000,
    }),
  )
  const enabled = settings.data?.enabled === true
  const active = !!filters.needsAttention
  // Shown while on, and while a stale filter is still applied so it can be cleared.
  if (!(enabled || active)) {
    return null
  }
  const label = t("needsAttention")
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ToolbarButton
            aria-label={label}
            aria-pressed={active}
            isActive={active}
            onClick={() =>
              onChange({
                ...filters,
                needsAttention: active ? undefined : true,
              })
            }
          />
        }
      >
        <AiInsightsIcon />
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}
