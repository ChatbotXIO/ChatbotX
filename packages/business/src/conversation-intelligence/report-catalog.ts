import type {
  IntelligenceReportId,
  intelligenceReportCatalog,
} from "@chatbotx.io/database/partials"

export {
  defaultHiddenReports,
  type IntelligenceReportId,
  intelligenceReportCatalog,
  intelligenceReportIds,
} from "@chatbotx.io/database/partials"
export type IntelligenceReportTab =
  (typeof intelligenceReportCatalog)[number][1]
export type IntelligenceReportCard = {
  id: IntelligenceReportId
  tab: IntelligenceReportTab
  unit: "count" | "percent" | "hours"
  basis: "period" | "current" | "series" | "breakdown"
  value: number | null
  previous: number | null
  change?: {
    kind: "percent" | "points" | "new" | "unavailable"
    value: number | null
  }
  rows: {
    label: string
    value: number | null
    series: string | null
    contactId?: string
    contactName?: string
    conversationId?: string
    findingTitle?: string
    findingCode?: string
  }[]
}
