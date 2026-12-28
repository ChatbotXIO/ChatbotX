"use client"

import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useQueryClient } from "@tanstack/react-query"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { SettingRow } from "@/components/setting-row"
import { orpc } from "@/lib/orpc/query"
import { updateAiPlatformAction } from "../actions/update-ai-platform.action"

type AiPlatformIntegrationCardProps = {
  workspaceId: string
  enabled: boolean
  available: boolean
  autoReply: boolean
  fallback: boolean
}

export function AiPlatformIntegrationCard({
  workspaceId,
  enabled,
  autoReply,
  fallback,
  available,
}: AiPlatformIntegrationCardProps) {
  const t = useTranslations()
  const router = useRouter()
  const queryClient = useQueryClient()

  const update = useAction(updateAiPlatformAction.bind(null, workspaceId), {
    onSuccess: async ({ data }) => {
      const queryKey = orpc.aiPlatformAPI.getStatus.queryKey({
        input: { workspaceId },
      })
      await queryClient.cancelQueries({ queryKey, exact: true })
      if (data) {
        queryClient.setQueryData(queryKey, data)
      }
      await queryClient.invalidateQueries({ queryKey, exact: true })
      if (data && !data.enabled && !data.available) {
        router.replace(`/space/${workspaceId}/settings/integrations`)
      } else {
        router.refresh()
      }
    },
  })
  const checked = update.isPending
    ? (update.input?.enabled ?? enabled)
    : enabled
  const autoReplyChecked = update.isPending
    ? (update.input?.autoReply ?? autoReply)
    : autoReply

  return (
    <>
      <SettingRow
        description={t("aiPlatform.workspace.enableDescription")}
        label={t("aiPlatform.workspace.enableLabel")}
      >
        <div className="flex flex-col gap-1">
          <Switch
            aria-label={t("aiPlatform.workspace.enableLabel")}
            checked={checked}
            disabled={update.isPending}
            onCheckedChange={(value) => update.execute({ enabled: value })}
          />
          {update.result.serverError && (
            <p className="text-destructive text-sm" role="alert">
              {update.result.serverError}
            </p>
          )}
        </div>
      </SettingRow>
      {checked && (
        <>
          <SettingRow
            description={t("aiPlatform.workspace.autoReplyDescription")}
            label={t("aiPlatform.workspace.autoReplyLabel")}
          >
            <Switch
              aria-label={t("aiPlatform.workspace.autoReplyLabel")}
              checked={autoReplyChecked}
              disabled={update.isPending || !(available || autoReply)}
              onCheckedChange={(value) => update.execute({ autoReply: value })}
            />
          </SettingRow>
          {!autoReplyChecked && (
            <SettingRow
              description={t("aiPlatform.workspace.fallbackDescription")}
              label={t("aiPlatform.workspace.fallbackLabel")}
            >
              <Switch
                aria-label={t("aiPlatform.workspace.fallbackLabel")}
                checked={
                  update.isPending
                    ? (update.input?.fallback ?? fallback)
                    : fallback
                }
                disabled={update.isPending}
                onCheckedChange={(value) => update.execute({ fallback: value })}
              />
            </SettingRow>
          )}
        </>
      )}
    </>
  )
}
