"use client"

import type {
  AdvertisingNetwork,
  HiddenFeature,
  WorkspaceMemberPermissions,
} from "@chatbotx.io/database/partials"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
} from "@chatbotx.io/ui/components/ui/sidebar"
import {
  AtomIcon,
  BrainIcon,
  ChartPieIcon,
  ChevronsRight,
  CrosshairIcon,
  LightbulbIcon,
  type LucideIcon,
  MegaphoneIcon,
  MessageCircleMoreIcon,
  NewspaperIcon,
  PhoneCallIcon,
  RadioIcon,
  SlidersHorizontalIcon,
  SquareKanbanIcon,
  UsersIcon,
  WebhookIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import type { ComponentProps } from "react"
import { BrandIcon } from "@/components/brand-icon"
import { NavHelp } from "@/components/nav-help"
import { NavMain } from "@/components/nav-main"
import { NavUsage, type QuotaSummary } from "@/components/nav-usage"
import { NavUser } from "@/components/nav-user"
import { SidebarSectionMenu } from "@/components/sidebar-section-menu"
import { WorkspaceSwitcher } from "@/components/workspace-switcher"
import { buildAdsMenu } from "@/features/ads/lib/ads-menu"
import type { WorkspaceResource } from "@/features/workspaces/schema/resource"
import { authClient } from "@/lib/auth/auth-client"
import {
  hasContactsAccess,
  hasConversionsReadAccess,
  hasWorkspacePermission,
  PERMISSION_NAV,
  type WorkspacePermissionKey,
} from "@/lib/auth/permission-routes"

type SidebarNavItem = {
  title: string
  url: string
  icon: LucideIcon
  /** A short tag after the title, e.g. "Beta" for a section still in progress. */
  badge?: string
  /** Highlights the item on routes its `url` does not prefix (a section menu's pages). */
  isActive?: boolean
} & (
  | {
      permission: WorkspacePermissionKey
      /** An extra visibility rule beyond the permission check below, computed once in the workspace layout via `resolveWorkspaceRealtimeGates`. */
      visible?: boolean
    }
  // An item whose rule is not a plain permission flag has only `visible`.
  | { permission?: undefined; visible: boolean }
)

const SETTINGS_GENERAL_URL_SEGMENT = "/settings/general"

export function AppSidebar({
  adsNetworksWithConnection,
  workspaceId,
  allWorkspaces,
  callHistoryNavVisible,
  canAccessManage,
  hiddenFeatures,
  isSuperAdmin,
  permissions,
  quota,
  scheduledForDeletion = false,
  ...props
}: ComponentProps<typeof Sidebar> & {
  /** Hidden ad networks the workspace still holds a connection of: their management pages stay in the Ads menu. */
  adsNetworksWithConnection: ReadonlySet<AdvertisingNetwork>
  workspaceId: string
  allWorkspaces: WorkspaceResource[]
  /** Gates the Calls nav item: call-history permission AND a connected
   * call-capable channel. */
  callHistoryNavVisible: boolean
  canAccessManage?: boolean
  /** Feature keys the tenant's white-label policy hides (section menus follow). */
  hiddenFeatures: ReadonlySet<HiddenFeature>
  isSuperAdmin?: boolean
  // Runtime may be a partial object (the jsonb column defaults to `{}`);
  // `hasWorkspacePermission` fails closed on any missing flag.
  permissions: WorkspaceMemberPermissions
  quota: QuotaSummary
  scheduledForDeletion?: boolean
}) {
  const t = useTranslations()
  const { data: session } = authClient.useSession()
  const pathname = usePathname()

  const adsMenu = buildAdsMenu(
    workspaceId,
    permissions,
    hiddenFeatures,
    adsNetworksWithConnection,
  )
  const sectionMenus = [
    {
      routePrefix: adsMenu.routePrefix,
      title: t("ads.title"),
      backLabel: t("ads.nav.backToMainMenu"),
      groups: adsMenu.groups.map((group) => ({
        label: group.labelKey ? t(group.labelKey) : undefined,
        items: group.items.map((item) => ({
          title: t(item.labelKey),
          url: item.url,
          icon: item.icon,
          badge: item.soon ? t("ads.nav.soon") : undefined,
        })),
      })),
    },
  ].filter((menu) => menu.groups.length > 0)

  const data = {
    user: {
      name: session?.user.name ?? "",
      email: session?.user.email ?? "",
      avatar: session?.user.image ?? "",
    },
    navMain: [
      {
        title: t("fields.analytics.label"),
        url: `/space/${workspaceId}/dashboard`,
        icon: ChartPieIcon,
        permission: PERMISSION_NAV.dashboard,
      },
      {
        title: t("fields.inbox.label"),
        url: `/space/${workspaceId}/inbox`,
        icon: MessageCircleMoreIcon,
        permission: PERMISSION_NAV.contacts,
      },
      {
        title: t("fields.pipelines.label"),
        url: `/space/${workspaceId}/pipelines`,
        icon: SquareKanbanIcon,
        permission: PERMISSION_NAV.pipelines,
      },
      {
        title: t("fields.flows.label"),
        url: `/space/${workspaceId}/flows`,
        icon: WorkflowIcon,
        permission: PERMISSION_NAV.flows,
      },
      {
        title: t("fields.contacts.label"),
        url: `/space/${workspaceId}/contacts`,
        icon: UsersIcon,
        permission: PERMISSION_NAV.contacts,
      },
      {
        title: t("aiAgent.title"),
        url: `/space/${workspaceId}/ai-agents`,
        icon: BrainIcon,
        permission: PERMISSION_NAV.flows,
      },
      {
        title: t("whatsapp.calls.page.title"),
        url: `/space/${workspaceId}/calls`,
        icon: PhoneCallIcon,
        permission: PERMISSION_NAV.contacts,
        visible: callHistoryNavVisible,
      },
      {
        // Brand label: the same word in every language.
        title: t("conversions.title"),
        url: `/space/${workspaceId}/conversions`,
        icon: CrosshairIcon,
        visible: hasConversionsReadAccess(permissions),
      },
      {
        title: t("ads.title"),
        // The section's first visible page.
        url: adsMenu.firstUrl ?? "",
        icon: MegaphoneIcon,
        badge: t("fields.beta"),
        isActive: pathname.startsWith(adsMenu.routePrefix),
        visible: adsMenu.firstUrl !== undefined,
      },
      {
        title: t("keywords.title"),
        url: `/space/${workspaceId}/automated-responses`,
        icon: AtomIcon,
        permission: "superAdmin",
      },
      {
        title: t("broadcasts.title"),
        url: `/space/${workspaceId}/broadcasts`,
        icon: RadioIcon,
        permission: PERMISSION_NAV.broadcasts,
      },
      {
        title: t("sequences.title"),
        url: `/space/${workspaceId}/sequences`,
        icon: ChevronsRight,
        permission: PERMISSION_NAV.sequences,
      },
      {
        title: t("triggers.title"),
        url: `/space/${workspaceId}/triggers`,
        icon: LightbulbIcon,
        permission: PERMISSION_NAV.triggers,
      },
      {
        title: t("webhooks.title"),
        url: `/space/${workspaceId}/webhooks`,
        icon: WebhookIcon,
        permission: PERMISSION_NAV.webhooks,
        // Inbound Webhooks is a tab of this section.
        isActive: pathname.startsWith(`/space/${workspaceId}/inbound-webhooks`),
      },
      {
        title: t("posts.title"),
        url: `/space/${workspaceId}/posts`,
        icon: NewspaperIcon,
        permission: PERMISSION_NAV.posts,
      },
      {
        title: t("tools.title"),
        url: `/space/${workspaceId}/tools`,
        icon: WrenchIcon,
        permission: PERMISSION_NAV.flows,
      },
      {
        title: t("settings.title"),
        url: `/space/${workspaceId}/settings/general`,
        icon: SlidersHorizontalIcon,
        permission: "superAdmin",
      },
    ] satisfies SidebarNavItem[],
  }

  const isNavItemVisible = (item: SidebarNavItem): boolean => {
    // `visible` overrides the default single-permission gate below for an
    // item whose rule isn't a plain permission flag (Calls, see
    // `callHistoryNavVisible`).
    if (item.visible !== undefined) {
      return item.visible
    }
    // Items gated on the `contacts` flag (Contacts, Inbox) use the shared
    // contacts-access rule, which also admits assigned-only members.
    if (item.permission === PERMISSION_NAV.contacts) {
      return hasContactsAccess(permissions)
    }
    return item.permission
      ? hasWorkspacePermission(permissions, item.permission)
      : false
  }

  const navMain = data.navMain.filter(isNavItemVisible).map((item) => ({
    ...item,
    disabled:
      scheduledForDeletion && !item.url.endsWith(SETTINGS_GENERAL_URL_SEGMENT),
  }))

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader className="gap-0 px-0 py-0">
        <Link
          className="flex h-12 items-center justify-center border-b"
          href="/"
        >
          <BrandIcon alt="Brand" />
        </Link>
        <div className="border-b px-1">
          <WorkspaceSwitcher workspaces={allWorkspaces} />
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarSectionMenu
          disabled={scheduledForDeletion}
          disabledTooltip={t("workspace.deletion.navDisabledTooltip")}
          menus={sectionMenus}
        >
          <NavMain
            disabledTooltip={t("workspace.deletion.navDisabledTooltip")}
            items={navMain}
          />
        </SidebarSectionMenu>
      </SidebarContent>
      <SidebarFooter>
        <NavUsage
          metrics={quota.metrics}
          planStatus={quota.planStatus}
          trialEndsAt={quota.trialEndsAt}
        />
        <NavUser
          canAccessManage={canAccessManage}
          isSuperAdmin={isSuperAdmin}
          planName={quota.planName}
          user={data.user}
        />
        <NavHelp />
      </SidebarFooter>
    </Sidebar>
  )
}
