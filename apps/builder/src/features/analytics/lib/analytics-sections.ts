/**
 * One section of the Analytics select. Its label is resolved in the select
 * component, which keeps every translation key a static literal.
 */
type AnalyticsSectionDefinition = {
  id: string
  /** Path below `/space/<workspaceId>/dashboard`. */
  segment: string
  /** Whether the shared Channel / Inbox controls describe this section's data. */
  showsSharedFilters: boolean
}

/**
 * Every section of the Analytics dashboard, in the order the select lists
 * them. Client-safe (no server imports). A new section is one entry here.
 */
export const ANALYTICS_SECTIONS = [
  {
    id: "conversationIntelligence",
    segment: "conversation-intelligence",
    showsSharedFilters: true,
  },
  {
    id: "contacts",
    segment: "contacts",
    showsSharedFilters: true,
  },
  {
    id: "conversations",
    segment: "conversations",
    showsSharedFilters: true,
  },
  {
    id: "posts",
    segment: "posts",
    showsSharedFilters: true,
  },
  {
    id: "conversions",
    segment: "conversions",
    showsSharedFilters: false,
  },
] as const satisfies readonly AnalyticsSectionDefinition[]

export type AnalyticsSection = (typeof ANALYTICS_SECTIONS)[number]
export type AnalyticsSectionId = AnalyticsSection["id"]

const SECTION_PATH = /^(\/space\/[^/]+\/dashboard)\/(.+?)\/?$/

/** The dashboard base path and the section the pathname is on, if any. */
export function resolveActiveAnalyticsSection(
  pathname: string,
): { base: string; section: AnalyticsSection } | null {
  const match = SECTION_PATH.exec(pathname)
  if (!match) {
    return null
  }
  const [, base = "", rest = ""] = match
  const section = ANALYTICS_SECTIONS.find(
    (candidate) =>
      rest === candidate.segment || rest.startsWith(`${candidate.segment}/`),
  )
  return section ? { base, section } : null
}
