import type {
  AdvertisingNetwork,
  HiddenFeature,
} from "@chatbotx.io/database/partials"
import type { LucideIcon } from "lucide-react"
import { ADS_PANEL_COOKIE, buildAdsMenu } from "@/features/ads/lib/ads-menu"
import {
  AUTOMATION_PANEL_COOKIE,
  buildAutomationMenu,
} from "@/features/automation/lib/automation-menu"
import type { PermissionsInput } from "@/lib/auth/permission-routes"

export interface SectionMenuItem {
  badgeKey?: string
  disabled?: boolean
  icon: LucideIcon
  labelKey: string
  url: string
}

interface SectionMenu {
  /** The item the pathname belongs to; without one the page is not in the section. */
  activeItem?: SectionMenuItem
  groups: { items: SectionMenuItem[]; labelKey?: string }[]
}

interface SectionMenuContext {
  hiddenFeatures: ReadonlySet<HiddenFeature>
  networksWithConnection: ReadonlySet<AdvertisingNetwork>
  pathname: string
  permissions: PermissionsInput
  scheduledForDeletion: boolean
  workspaceId: string
}

interface WorkspaceSection {
  /** Remembers whether the desktop column is open. */
  cookie: string
  /** Its pages' frame cards (`Card pageFrame`) lie flat in the content column. */
  flatPageCards: boolean
  resolve: (context: SectionMenuContext) => SectionMenu
  titleKey: string
}

const WORKSPACE_SECTIONS = {
  automation: {
    titleKey: "automation.title",
    cookie: AUTOMATION_PANEL_COOKIE,
    flatPageCards: true,
    resolve: (context) => {
      const { items, activeItem } = buildAutomationMenu(context)
      return { activeItem, groups: [{ items }] }
    },
  },
  ads: {
    titleKey: "ads.title",
    cookie: ADS_PANEL_COOKIE,
    flatPageCards: false,
    resolve: ({
      workspaceId,
      permissions,
      hiddenFeatures,
      networksWithConnection,
      pathname,
      scheduledForDeletion,
    }) => {
      const menu = buildAdsMenu(
        workspaceId,
        permissions,
        hiddenFeatures,
        networksWithConnection,
      )
      const toSectionItem = (
        item: (typeof menu.groups)[number]["items"][number],
      ): SectionMenuItem => ({
        url: item.url,
        labelKey: item.labelKey,
        icon: item.icon,
        badgeKey: item.soon ? "ads.nav.soon" : undefined,
        disabled: scheduledForDeletion,
      })
      const activeItem = menu.activeItemFor(pathname)
      return {
        activeItem: activeItem && toSectionItem(activeItem),
        groups: menu.groups.map((group) => ({
          labelKey: group.labelKey,
          items: group.items.map(toSectionItem),
        })),
      }
    },
  },
} satisfies Record<string, WorkspaceSection>

export type SectionId = keyof typeof WORKSPACE_SECTIONS

const SECTION_IDS = Object.keys(WORKSPACE_SECTIONS) as SectionId[]

/** Whether each section's column starts open: closed only once its cookie says so. */
export function resolveOpenSections(cookieStore: {
  get: (name: string) => { value: string } | undefined
}): Record<SectionId, boolean> {
  return Object.fromEntries(
    SECTION_IDS.map((id) => [
      id,
      cookieStore.get(WORKSPACE_SECTIONS[id].cookie)?.value !== "false",
    ]),
  ) as Record<SectionId, boolean>
}

interface ActiveWorkspaceSection extends Omit<WorkspaceSection, "resolve"> {
  activeItem: SectionMenuItem
  groups: SectionMenu["groups"]
  id: SectionId
}

/** The section the pathname is in, with its menu as this member sees it. */
export function findWorkspaceSection(
  context: SectionMenuContext,
): ActiveWorkspaceSection | undefined {
  for (const id of SECTION_IDS) {
    const { resolve, ...section } = WORKSPACE_SECTIONS[id]
    const { activeItem, groups } = resolve(context)
    if (activeItem) {
      return { ...section, id, activeItem, groups }
    }
  }
}
