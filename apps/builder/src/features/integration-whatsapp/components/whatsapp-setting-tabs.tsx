"use client"

import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { memo, useMemo } from "react"
import { AppTab } from "@/components/app-tab"

type TabConfig = {
  readonly value: string
  readonly translationKey: string
}

const META_BUSINESS_AGENT_TAB = "meta-business-agent"

type WhatsappSettingTabsProps = {
  // Members only see the "AI Agent (Meta)" tab; the rest is super-admin only.
  canManage: boolean
}

const TAB_CONFIGS: readonly TabConfig[] = [
  {
    value: "useful-links",
    translationKey: "whatsapp.tabs.usefulLinks",
  },
  {
    value: "settings",
    translationKey: "whatsapp.tabs.settings",
  },
  {
    value: "calls",
    translationKey: "whatsapp.tabs.calls",
  },
  {
    value: "message-templates",
    translationKey: "whatsapp.tabs.messageTemplates",
  },
  {
    value: "flows",
    translationKey: "whatsapp.tabs.flows",
  },
  {
    value: "ecommerce",
    translationKey: "whatsapp.tabs.ecommerce",
  },
  {
    value: META_BUSINESS_AGENT_TAB,
    translationKey: "whatsapp.tabs.metaBusinessAgent",
  },
  {
    value: "ads",
    translationKey: "whatsapp.tabs.conversionsApi",
  },
  {
    value: "account-healths",
    translationKey: "whatsapp.tabs.accountHealths",
  },
] as const

export const WhatsappSettingTabs = memo(function WhatsappSettingTabsComponent({
  canManage,
}: WhatsappSettingTabsProps) {
  const t = useTranslations()
  const pathname = usePathname()

  const activeTab = useMemo(() => pathname.split("/").pop() ?? "", [pathname])

  const basePath = useMemo(() => {
    const segments = pathname.split("/").filter(Boolean)
    const lastSegment = segments.at(-1)

    if (lastSegment && TAB_CONFIGS.some((tab) => tab.value === lastSegment)) {
      return `/${segments.slice(0, -1).join("/")}`
    }

    return `/${segments.join("/")}`
  }, [pathname])

  const visibleTabs = canManage
    ? TAB_CONFIGS
    : TAB_CONFIGS.filter((tab) => tab.value === META_BUSINESS_AGENT_TAB)

  return (
    <AppTab
      tabs={visibleTabs.map((tab) => ({
        label: t(tab.translationKey),
        href: `${basePath}/${tab.value}`,
        isActive: activeTab === tab.value,
      }))}
    />
  )
})
