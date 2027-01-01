"use client"

import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { AppTab } from "@/components/app-tab"
import { TOOLS_CONFIG } from "@/features/tools/tools-list"
import { useWorkspaceId } from "@/hooks/routing"

const COMMENT_CHANNELS = TOOLS_CONFIG.filter(
  (config) => "channelLabelKey" in config,
)

/** One tab per channel with comment automation, above that channel's pages. */
export function CommentsTabs() {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const pathname = usePathname()

  return (
    <AppTab
      tabs={COMMENT_CHANNELS.map((channel) => {
        const href = channel.getLink(workspaceId)
        return {
          label: t(channel.channelLabelKey),
          href,
          isActive: pathname === href || pathname.startsWith(`${href}/`),
        }
      })}
    />
  )
}
