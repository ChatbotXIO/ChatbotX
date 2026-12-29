"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import {
  type MessageTemplatesSubTab,
  messageTemplatesSubTabs,
} from "./schema/query"

type MessageTemplatesSubTabsProps = {
  active: MessageTemplatesSubTab
}

const labelKeys: Record<MessageTemplatesSubTab, string> = {
  templates: "messenger.messageTemplate.subTabs.templates",
  "content-sets": "messenger.messageTemplate.subTabs.contentSets",
}

/** "Danh sách mẫu" / "Điền sẵn": links, so the active tab is in the URL and survives a reload. */
export function MessageTemplatesSubTabs({
  active,
}: MessageTemplatesSubTabsProps) {
  const t = useTranslations()
  const pathname = usePathname()

  return (
    <nav
      aria-label={t("messenger.messageTemplate.subTabs.label")}
      className="flex gap-1 rounded-lg bg-muted p-1"
    >
      {messageTemplatesSubTabs.map((tab) => (
        <Link
          aria-current={tab === active ? "page" : undefined}
          className={cn(
            "min-h-9 flex-1 rounded-md px-4 py-2 text-center font-medium text-sm sm:flex-none",
            tab === active
              ? "bg-background shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
          href={tab === "templates" ? pathname : `${pathname}?tab=${tab}`}
          key={tab}
          replace
        >
          {t(labelKeys[tab])}
        </Link>
      ))}
    </nav>
  )
}
