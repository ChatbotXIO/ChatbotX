"use client"

import { useTranslations } from "next-intl"
import { AppTab } from "@/components/app-tab"
import { useCanManageWorkspaceSettings } from "@/features/workspaces/provider/workspace-settings-access-provider"
import { useWorkspaceId } from "@/hooks/routing"

/** Each Webhooks tab: its list page and its label. */
const WEBHOOKS_TABS = {
  outbound: { segment: "webhooks", labelKey: "webhooks.tabs.outbound" },
  inbound: { segment: "inbound-webhooks", labelKey: "inboundWebhooks.title" },
} as const

export type WebhooksTabKey = keyof typeof WEBHOOKS_TABS

interface WebhooksTabsProps {
  active: WebhooksTabKey
}

/**
 * Outbound and Inbound Webhooks as one section. Inbound Webhooks is for
 * members who manage the workspace (`superAdmin`), so anyone else would see a
 * lone tab: render nothing. A UI hint only, each page keeps its own guard.
 */
export function WebhooksTabs({ active }: WebhooksTabsProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const canManage = useCanManageWorkspaceSettings()

  if (!canManage) {
    return null
  }

  return (
    <AppTab
      tabs={Object.entries(WEBHOOKS_TABS).map(([key, tab]) => ({
        label: t(tab.labelKey),
        href: `/space/${workspaceId}/${tab.segment}`,
        isActive: key === active,
      }))}
    />
  )
}
