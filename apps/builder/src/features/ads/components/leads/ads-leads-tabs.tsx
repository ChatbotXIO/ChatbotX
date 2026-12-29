import Link from "next/link"
import { useTranslations } from "next-intl"
import type { AdsLeadsTab } from "../../schema/ads-leads-search-params"

const LABEL_KEY = {
  leads: "ads.leads.tabs.leads",
  automations: "ads.leads.tabs.automations",
  forms: "ads.leads.tabs.forms",
  google: "ads.leads.tabs.google",
} as const satisfies Record<AdsLeadsTab, string>

/** The tabs of Ads > Leads, as links: the tab is in the URL, so it survives a reload and a shared link. */
export function AdsLeadsTabs({
  active,
  tabs,
  workspaceId,
}: {
  active: AdsLeadsTab
  tabs: readonly AdsLeadsTab[]
  workspaceId: string
}) {
  const t = useTranslations()
  return (
    <nav aria-label={t("ads.leads.tabs.aria")} className="flex gap-1 border-b">
      {tabs.map((tab) => (
        <Link
          aria-current={tab === active ? "page" : undefined}
          className="-mb-px min-h-11 border-transparent border-b-2 px-4 py-2.5 font-medium text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:border-primary aria-[current=page]:text-foreground"
          href={`/space/${workspaceId}/ads/leads?tab=${tab}`}
          key={tab}
        >
          {t(LABEL_KEY[tab])}
        </Link>
      ))}
    </nav>
  )
}
