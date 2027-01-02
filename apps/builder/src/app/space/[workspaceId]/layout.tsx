import {
  canUseOwnCredentials,
  inboxService,
  integrationService,
  isBillingEnabled,
  isSuperAdmin,
  isSupportConsentRequired,
  isWorkspaceScheduledForDeletion,
  quotaEnforcementService,
} from "@chatbotx.io/business"
import { resolveTimezone } from "@chatbotx.io/business/ads-analytics/date-range"
import {
  SidebarInset,
  SidebarMobileHandle,
  SidebarProvider,
  SidebarTrigger,
} from "@chatbotx.io/ui/components/ui/sidebar"
import { getIdFromParams } from "@chatbotx.io/utils"
import { CALL_CAPABLE_CHANNELS } from "@chatbotx.io/utils/channel"
import { cookies } from "next/headers"
import { notFound } from "next/navigation"
import type { CSSProperties } from "react"
import { AppSidebar } from "@/components/app-sidebar"
import { ExpiredBanner } from "@/components/expired-banner"
import { SHELL_CONTENT_CLASS } from "@/components/full-bleed"
import type { QuotaSummary } from "@/components/nav-usage"
import {
  NavigationPendingBoundary,
  NavigationPendingProvider,
} from "@/components/navigation-pending"
import { RefreshOnNavigation } from "@/components/refresh-on-navigation"
import { ScheduledDeletionBanner } from "@/components/scheduled-deletion-banner"
import { SupportAccessBanner } from "@/components/support-access-banner"
import { TokenRefreshErrorDialog } from "@/components/token-refresh-error-dialog"
import { WorkspaceDeletionTabSync } from "@/components/workspace-deletion-tab-sync"
import { WorkspaceRealtimeShell } from "@/components/workspace-realtime-shell"
import { isCloud } from "@/env"
import { AnalyticsApiProvider } from "@/features/analytics/components/analytics-api-provider"
import { CouponTopicStoreProvider } from "@/features/coupons/provider/coupon-topic-store-context"
import { resolveOpenSections } from "@/features/section-menus/sections"
import { WorkspaceSectionShell } from "@/features/section-menus/workspace-section-shell"
import { getTenantSettings } from "@/features/tenant/utils"
import { WorkspaceDisplaySettingsProvider } from "@/features/workspaces/provider/workspace-display-settings-provider"
import { WorkspaceSettingsAccessProvider } from "@/features/workspaces/provider/workspace-settings-access-provider"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { enforcePasswordCurrent } from "@/lib/auth/require-password-current"
import {
  getCurrentUserAndHostScopedWorkspaces,
  getCurrentUserAndTargetWorkspace,
} from "@/lib/auth/utils"
import { buildWorkspaceQuotaMetrics } from "@/lib/quota-metrics"
import { enforceWorkspaceNotScheduledForDeletionFromRequest } from "@/lib/workspace/require-not-scheduled-for-deletion"
import { resolveAdsNetworksWithConnection } from "@/lib/workspace/resolve-ads-networks-with-connection"
import { resolveHiddenFeatures } from "@/lib/workspace/resolve-hidden-features"
import { resolveWorkspaceRealtimeGates } from "@/lib/workspace/resolve-workspace-realtime-gates"
import { getWorkspaceBlockStateForRender } from "@/lib/workspace-quota"

/** The workspace menu's widths: expanded, and a rail that fits its 40px rows. */
const WORKSPACE_SIDEBAR_STYLE = {
  "--sidebar-width": "215px",
  "--sidebar-width-icon": "3.5rem",
} as CSSProperties

export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const userAndWorkspaces = await getCurrentUserAndHostScopedWorkspaces()
  if (!userAndWorkspaces) {
    return notFound()
  }
  enforcePasswordCurrent(userAndWorkspaces.user)

  const userAndWorkspace = await getCurrentUserAndTargetWorkspace(workspaceId)
  if (!userAndWorkspace) {
    return notFound()
  }

  const {
    user,
    targetWorkspace,
    targetWorkspaceMember,
    isSupportSession,
    allWorkspaces: memberWorkspaces,
  } = userAndWorkspace

  // Plan + usage limits apply only where the deployment bills its users (cloud,
  // or a licensed Enterprise). The reseller surfaces stay cloud-only.
  const cloud = isCloud()
  const billing = await isBillingEnabled()

  const [
    { storageUrl },
    canAccessManage,
    superAdmin,
    consentRequired,
    hiddenFeatures,
    adsNetworksWithConnection,
  ] = await Promise.all([
    getTenantSettings(),
    cloud ? canUseOwnCredentials(user.id) : false,
    isSuperAdmin(user),
    isSupportConsentRequired(),
    resolveHiddenFeatures(workspaceId),
    resolveAdsNetworksWithConnection(workspaceId),
  ])

  const [
    { blocked, blockReason, quota, trialEndsAt },
    usage,
    tokenRefreshErrors,
    hasCallCapableChannel,
  ] = await Promise.all([
    getWorkspaceBlockStateForRender(targetWorkspace.ownerId),
    billing
      ? quotaEnforcementService.getWorkspaceUsageSummary({
          userId: targetWorkspace.ownerId,
          workspaceId,
        })
      : null,
    integrationService.findTokenRefreshErrorsByWorkspaceId(workspaceId),
    // Gates the sidebar's Calls entry only (see `callHistoryNavVisible`):
    // a workspace that has never connected a call-capable channel can never
    // have call rows, so the entry would lead to a permanently empty page.
    inboxService.hasAnyChannel({
      workspaceId,
      channels: CALL_CAPABLE_CHANNELS,
    }),
  ])

  const canManageSettings = hasWorkspacePermission(
    targetWorkspaceMember.permissions,
    "superAdmin",
  )
  await enforceWorkspaceNotScheduledForDeletionFromRequest(
    targetWorkspace,
    canManageSettings,
  )

  // A support session's workspace has no real membership row, so it is never
  // in the canonical workspace list — append it so the sidebar switcher still
  // shows the workspace currently being viewed.
  const allWorkspaces = isSupportSession
    ? [
        ...memberWorkspaces,
        {
          ...targetWorkspace,
          logo: targetWorkspace.logo
            ? new URL(targetWorkspace.logo, storageUrl).toString()
            : null,
        },
      ]
    : memberWorkspaces

  const quotaSummary: QuotaSummary = {
    planName: quota?.planName ?? null,
    planStatus: quota?.planStatus ?? null,
    trialEndsAt,
    metrics: buildWorkspaceQuotaMetrics(usage),
  }

  const cookieStore = await cookies()
  const defaultOpen = cookieStore.get("sidebar_state")?.value === "true"

  const defaultOpenSections = resolveOpenSections(cookieStore)

  const scheduledForDeletion = isWorkspaceScheduledForDeletion(targetWorkspace)

  const realtimeGates = resolveWorkspaceRealtimeGates({
    permissions: targetWorkspaceMember.permissions,
    isSupportSession,
    scheduledForDeletion,
    blocked,
    hasCallCapableChannel,
  })

  return (
    // `has-data-full-bleed:h-svh` caps the shell at the viewport for pages
    // that own the whole screen (the inbox — see `components/full-bleed.tsx`).
    // The wrapper's own `min-h-svh` is only a floor, so without this a
    // full-bleed page's `flex-1` has no definite height to resolve against and
    // grows with its content instead: the inbox composer ends up below the fold
    // on a short viewport. Scoping it to `:has()` keeps every ordinary page
    // scrolling the body exactly as before.
    <NavigationPendingProvider>
      <SidebarProvider
        className="has-data-full-bleed:h-svh"
        defaultOpen={defaultOpen}
        style={WORKSPACE_SIDEBAR_STYLE}
      >
        <AppSidebar
          adsNetworksWithConnection={adsNetworksWithConnection}
          allWorkspaces={allWorkspaces}
          callHistoryNavVisible={realtimeGates.callHistoryNavVisible}
          canAccessManage={canAccessManage}
          hiddenFeatures={hiddenFeatures}
          isSuperAdmin={superAdmin}
          permissions={targetWorkspaceMember.permissions}
          quota={quotaSummary}
          scheduledForDeletion={scheduledForDeletion}
          workspaceId={workspaceId}
        />
        <SidebarInset>
          {/*
          `min-h-0` lets this column shrink to the capped shell above instead of
          being floored at its content height — without it the cap is inert and
          a full-bleed page still overflows.
        */}
          <main
            className={`flex min-h-0 min-w-0 flex-1 flex-col ${SHELL_CONTENT_CLASS}`}
          >
            <WorkspaceDeletionTabSync
              scheduledForDeletion={scheduledForDeletion}
              workspaceId={workspaceId}
            />
            {!scheduledForDeletion && (
              <RefreshOnNavigation workspaceId={workspaceId} />
            )}
            {/*
            No box of its own. The attribute lets a page that bleeds to the top
            of `<main>` (`SHELL_BLEED_CLASS`) tell that a banner is above it.
          */}
            <div className="contents" data-workspace-banners="">
              <ScheduledDeletionBanner scheduled={scheduledForDeletion} />
              {isSupportSession && (
                <SupportAccessBanner
                  consentRequired={consentRequired}
                  supportAccessUntil={targetWorkspace.supportAccessUntil}
                />
              )}
              <ExpiredBanner blocked={blocked} reason={blockReason} />
            </div>
            <TokenRefreshErrorDialog
              errors={tokenRefreshErrors}
              workspaceId={workspaceId}
            />
            <AnalyticsApiProvider>
              <CouponTopicStoreProvider
                autoInitialize={false}
                workspaceId={workspaceId}
              >
                <WorkspaceRealtimeShell
                  callHistoryEnabled={realtimeGates.callHistoryEnabled}
                  callingEnabled={realtimeGates.callingEnabled}
                  realtimeEnabled={realtimeGates.realtimeEnabled}
                >
                  <WorkspaceDisplaySettingsProvider
                    timeDisplayFormat={targetWorkspace.timeDisplayFormat}
                    timezone={resolveTimezone(targetWorkspace.timezone)}
                  >
                    <WorkspaceSettingsAccessProvider
                      canManageSettings={canManageSettings}
                    >
                      <WorkspaceSectionShell
                        defaultOpenSections={defaultOpenSections}
                        hiddenFeatures={hiddenFeatures}
                        networksWithConnection={adsNetworksWithConnection}
                        permissions={targetWorkspaceMember.permissions}
                        scheduledForDeletion={scheduledForDeletion}
                        workspaceId={workspaceId}
                      >
                        <NavigationPendingBoundary>
                          {children}
                        </NavigationPendingBoundary>
                      </WorkspaceSectionShell>
                    </WorkspaceSettingsAccessProvider>
                  </WorkspaceDisplaySettingsProvider>
                </WorkspaceRealtimeShell>
              </CouponTopicStoreProvider>
            </AnalyticsApiProvider>
          </main>
          <SidebarTrigger className="absolute -inset-s-2 top-3 z-10 hidden border md:inline-flex" />
          {/*
          Below `md` the sidebar collapses into a Sheet and `SidebarTrigger`
          above is hidden, so this handle is the only way in on a phone. It
          floats on the screen edge rather than sitting in a top bar: the
          viewport belongs to the page content.
        */}
          <SidebarMobileHandle />
        </SidebarInset>
      </SidebarProvider>
    </NavigationPendingProvider>
  )
}
