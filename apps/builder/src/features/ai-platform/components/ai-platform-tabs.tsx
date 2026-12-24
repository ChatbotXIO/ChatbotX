"use client"

import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { AppTab } from "@/components/app-tab"
import {
  type AiPlatformSubPage,
  aiPlatformBasePath,
  aiPlatformSubPages,
} from "../lib/routes"
import type { AiPlatformScopeKind } from "../schema/action"

const labelKeyBySubPage = {
  providers: "aiPlatform.tabs.providers",
  usage: "aiPlatform.tabs.transactions",
} as const satisfies Record<AiPlatformSubPage, string>

/** The route tabs of the AI Platform screen: one URL per sub-page. */
export function AiPlatformTabs({
  scopeKind,
}: {
  scopeKind: AiPlatformScopeKind
}) {
  const t = useTranslations()
  const pathname = usePathname()
  const basePath = aiPlatformBasePath[scopeKind]

  return (
    <AppTab
      tabs={aiPlatformSubPages.map((subPage) => {
        const href = `${basePath}/${subPage}`
        return {
          label: t(labelKeyBySubPage[subPage]),
          href,
          isActive: pathname === href || pathname.startsWith(`${href}/`),
        }
      })}
    />
  )
}
