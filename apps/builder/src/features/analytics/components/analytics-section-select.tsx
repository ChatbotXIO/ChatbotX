"use client"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { usePathname, useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useQueryStates } from "nuqs"
import {
  ANALYTICS_SECTIONS,
  type AnalyticsSectionId,
  resolveActiveAnalyticsSection,
} from "../lib/analytics-sections"
import {
  sharedFilterParsers,
  withSharedFilters,
} from "../lib/shared-filter-params"

type Translator = ReturnType<typeof useTranslations>

/**
 * Every section label as a static literal key, so the i18n audit sees each one
 * and a new section fails to compile until it has a label.
 */
function sectionLabels(t: Translator): Record<AnalyticsSectionId, string> {
  return {
    conversationIntelligence: t("conversationIntelligence.title"),
    contacts: t("analytics.contacts"),
    conversations: t("analytics.conversations"),
    posts: t("analytics.sections.posts"),
    conversions: t("conversions.title"),
  }
}

/**
 * Switches between the Analytics dashboard's sections (Contacts, Conversations,
 * Posts, Conversions); the active one follows the pathname. Switching carries
 * the shared Channel / Inbox selection (and nothing else) to the next section.
 * Navigating shows the workspace route skeleton, so no spinner here.
 */
export function AnalyticsSectionSelect() {
  const t = useTranslations()
  const router = useRouter()
  const pathname = usePathname()
  const [filters] = useQueryStates(sharedFilterParsers)
  const current = resolveActiveAnalyticsSection(pathname)
  if (!current) {
    return null
  }

  const labels = sectionLabels(t)
  const items = ANALYTICS_SECTIONS.map((section) => ({
    value: section.id,
    label: labels[section.id],
  }))

  const onChange = (value: unknown) => {
    const next = ANALYTICS_SECTIONS.find((section) => section.id === value)
    if (next && next.id !== current.section.id) {
      router.push(
        withSharedFilters(`${current.base}/${next.segment}`, {
          channels: filters.channels,
          inboxIds: filters.inboxIds,
        }),
      )
    }
  }

  return (
    <Select items={items} onValueChange={onChange} value={current.section.id}>
      <SelectTrigger
        aria-label={t("fields.analytics.label")}
        className="w-full"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
