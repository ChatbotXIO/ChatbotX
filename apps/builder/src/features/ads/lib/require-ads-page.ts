import { getAssignedContactsUserId } from "@chatbotx.io/business"
import { resolveTimezone } from "@chatbotx.io/business/ads-analytics/date-range"
import { notFound } from "next/navigation"
import {
  hasLeadDataAccess,
  hasWorkspacePermission,
} from "@/lib/auth/permission-routes"
import { requireWorkspaceMembership } from "@/lib/auth/require-workspace-permission"
import { resolveAdsNetworksWithConnection } from "@/lib/workspace/resolve-ads-networks-with-connection"
import { resolveHiddenFeatures } from "@/lib/workspace/resolve-hidden-features"
import { buildAdsMenu, isAdsFeatureHidden } from "./ads-menu"

/**
 * Server guard of the whole Ads section: 404s unless the member sees at least
 * one Ads page (permissions + hidden features, one rule set with the sidebar).
 * Membership alone opens Lead Ads, so a member with no Ads permission still
 * gets the section.
 * Menu visibility is not authorization, so every page also calls
 * {@link requireAdsPage}.
 */
export async function loadAdsMenu(workspaceId: string) {
  const [
    { targetWorkspace, targetWorkspaceMember },
    hiddenFeatures,
    networksWithConnection,
  ] = await Promise.all([
    requireWorkspaceMembership(workspaceId),
    resolveHiddenFeatures(workspaceId),
    resolveAdsNetworksWithConnection(workspaceId),
  ])
  const menu = buildAdsMenu(
    workspaceId,
    targetWorkspaceMember.permissions,
    hiddenFeatures,
    networksWithConnection,
  )
  if (menu.firstUrl === undefined) {
    notFound()
  }
  return {
    menu,
    firstUrl: menu.firstUrl,
    member: targetWorkspaceMember,
    hiddenFeatures,
    workspaceCreatedAt: targetWorkspace.createdAt,
    workspaceTimezone: targetWorkspace.timezone,
  }
}

const isAdsPageVisible = (
  menu: Awaited<ReturnType<typeof loadAdsMenu>>["menu"],
  page: string,
) => menu.pageUrls.has(`${menu.routePrefix}${page}`)

/**
 * Same access as `/ads`: 404s for a non-member or when no Ads page is visible;
 * otherwise null when the member may open `page`, else the first page they may
 * (a hidden Overview must not turn an old link into a 404).
 */
export async function resolveAdsPageOrFirst(
  workspaceId: string,
  page: string,
): Promise<string | null> {
  const { menu, firstUrl } = await loadAdsMenu(workspaceId)
  return isAdsPageVisible(menu, page) ? null : firstUrl
}

/** 404s unless `page` (a path segment of the Ads menu) is visible to the member; reports whether they may also change things (`ads`, the one manage rule every Ads page passes down). */
export async function requireAdsPage(workspaceId: string, page: string) {
  const {
    menu,
    member,
    hiddenFeatures,
    workspaceCreatedAt,
    workspaceTimezone,
  } = await loadAdsMenu(workspaceId)
  if (!isAdsPageVisible(menu, page)) {
    notFound()
  }
  const { permissions } = member
  const canManage = hasWorkspacePermission(permissions, "ads")
  return {
    canManage,
    /** Leads carry personal data: see `hasLeadDataAccess`. */
    canUseLeadData: hasLeadDataAccess(permissions),
    /** The signed-in member's user id (the history marks their own changes). */
    userId: member.userId,
    // The export lists every ad contact: refused to a member limited to their assigned ones.
    canExport: canManage && !getAssignedContactsUserId(member),
    // The WhatsApp broadcast shortcut opens /broadcasts/create, which needs `broadcast`.
    canBroadcast: hasWorkspacePermission(permissions, "broadcast"),
    // Channel settings (connecting a channel, its Conversions API tab) stay super-admin pages.
    isSuperAdmin: hasWorkspacePermission(permissions, "superAdmin"),
    /** The tenant hides Meta Ads: pages leave out their Meta-only parts. */
    isMetaHidden: isAdsFeatureHidden(hiddenFeatures, "ads.meta"),
    /** Floors the "Lifetime" date preset at workspace birth. */
    workspaceCreatedAt,
    /** The last timezone fallback of the pages' reads, as the server resolves it. */
    workspaceTimezone: resolveTimezone(workspaceTimezone),
  }
}
