import {
  isBillingEnabled,
  readSendDefaultCurrencies,
} from "@chatbotx.io/business"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import type { ReactNode } from "react"
import { ConversionsAccessProvider } from "@/features/conversions/components/conversions-access-provider"
import { ConversionsTabs } from "@/features/conversions/components/conversions-tabs"
import { hasUnrestrictedContactScope } from "@/features/conversions/lib/caller-scope"
import {
  hasContactsAccess,
  hasWorkspacePermission,
} from "@/lib/auth/permission-routes"
import { requireConversionsReadAccess } from "@/lib/auth/require-workspace-permission"
import { getWorkspaceBlockStateForRender } from "@/lib/workspace-quota"

export default async function ConversionsLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  // No Conversions read access: 404, like every other permission-gated area.
  const { targetWorkspaceMember, targetWorkspace } =
    await requireConversionsReadAccess(workspaceId)
  const { permissions } = targetWorkspaceMember
  const isSuperAdmin = hasWorkspacePermission(permissions, "superAdmin")
  const blockState = (await isBillingEnabled())
    ? await getWorkspaceBlockStateForRender(targetWorkspace.ownerId)
    : null

  return (
    <ConversionsAccessProvider
      access={{
        isSuperAdmin,
        canSearchContacts: hasContactsAccess(permissions),
        mustPickContact: !hasUnrestrictedContactScope(targetWorkspaceMember),
        canSend: hasWorkspacePermission(permissions, "conversions"),
        canUseOrders: hasWorkspacePermission(permissions, "ecommerce"),
        targetCountry: targetWorkspace.targetCountry ?? null,
        defaultCurrency: await readSendDefaultCurrencies(targetWorkspace),
        isExpired: blockState?.blocked ?? false,
      }}
    >
      <ConversionsTabs workspaceId={workspaceId} />
      {children}
    </ConversionsAccessProvider>
  )
}
