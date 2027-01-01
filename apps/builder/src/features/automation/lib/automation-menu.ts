import {
  AtomIcon,
  ChevronsRight,
  LightbulbIcon,
  type LucideIcon,
  MessageSquareTextIcon,
  WebhookIcon,
  WorkflowIcon,
} from "lucide-react"
import {
  hasWorkspacePermission,
  PERMISSION_NAV,
  type PermissionsInput,
  type WorkspacePermissionKey,
} from "@/lib/auth/permission-routes"

export const AUTOMATION_PANEL_COOKIE = "automation_panel_state"
export const AUTOMATION_PANEL_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

interface AutomationMenuItem {
  icon: LucideIcon
  labelKey: string
  permission: WorkspacePermissionKey
  /** First segments after `/space/<workspaceId>/` that belong to the item; the first one is where it lands. */
  routes: readonly [string, ...string[]]
}

const AUTOMATION_MENU_ITEMS = [
  {
    labelKey: "flows.title",
    icon: WorkflowIcon,
    permission: PERMISSION_NAV.flows,
    // The Flows page's tab strip spans these sibling routes.
    routes: ["flows", "tags", "custom-fields", "email-topics", "error-logs"],
  },
  {
    labelKey: "automation.comments.title",
    icon: MessageSquareTextIcon,
    permission: PERMISSION_NAV.flows,
    routes: [
      "fb-comments",
      "ig-comments",
      "threads-comments",
      "tiktok-comments",
    ],
  },
  {
    labelKey: "keywords.title",
    icon: AtomIcon,
    permission: "superAdmin",
    routes: ["automated-responses", "page-automated-responses"],
  },
  {
    labelKey: "sequences.title",
    icon: ChevronsRight,
    permission: PERMISSION_NAV.sequences,
    routes: ["sequences"],
  },
  {
    labelKey: "triggers.title",
    icon: LightbulbIcon,
    permission: PERMISSION_NAV.triggers,
    routes: ["triggers"],
  },
  {
    labelKey: "webhooks.title",
    icon: WebhookIcon,
    permission: PERMISSION_NAV.webhooks,
    // Inbound Webhooks is a tab of the Webhooks page.
    routes: ["webhooks", "inbound-webhooks"],
  },
] as const satisfies readonly AutomationMenuItem[]

/** The Automation section for one member: only the items they may see, and the one the current page belongs to. */
export function buildAutomationMenu({
  workspaceId,
  permissions,
  pathname,
}: {
  workspaceId: string
  permissions: PermissionsInput
  pathname: string
}) {
  const workspacePrefix = `/space/${workspaceId}/`
  const segment = pathname.startsWith(workspacePrefix)
    ? pathname.slice(workspacePrefix.length).split("/")[0]
    : undefined
  const items = AUTOMATION_MENU_ITEMS.filter((item) =>
    hasWorkspacePermission(permissions, item.permission),
  ).map((item) => ({ ...item, url: `${workspacePrefix}${item.routes[0]}` }))
  return {
    items,
    firstUrl: items[0]?.url,
    activeItem: items.find((item) =>
      item.routes.some((route) => route === segment),
    ),
  }
}
