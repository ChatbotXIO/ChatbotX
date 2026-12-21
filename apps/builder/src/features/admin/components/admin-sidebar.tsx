"use client"

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
} from "@chatbotx.io/ui/components/ui/sidebar"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { BrandIcon } from "@/components/brand-icon"
import { NavMain } from "@/components/nav-main"
import { NavUser } from "@/components/nav-user"
import { isCloud, isEnterprise } from "@/env"
import { authClient } from "@/lib/auth/auth-client"
import { buildAdminNavGroups } from "./admin-nav-items"

/**
 * Super-admin sidebar for the `/admin` console.
 * Gated by `isSuperAdmin` in the parent layout; no auth check needed here.
 */
export function AdminSidebar({
  licenseFeatures,
  showEnterpriseItems,
  billingEnabled,
  portalConnected,
}: {
  /** Per-feature license flags; a page whose feature is off would 404. */
  licenseFeatures: { auditLog: boolean; customBranding: boolean }
  showEnterpriseItems: boolean
  billingEnabled: boolean
  portalConnected: boolean
}) {
  const t = useTranslations()
  const tManage = useTranslations("manageSidebar")
  const { data: session } = authClient.useSession()

  const user = {
    name: session?.user.name ?? "",
    email: session?.user.email ?? "",
    avatar: session?.user.image ?? "",
  }

  const groups = buildAdminNavGroups({
    t,
    entitled: showEnterpriseItems,
    licenseFeatures,
    cloud: isCloud(),
    enterprise: isEnterprise(),
    billing: billingEnabled,
    portalConnected,
  })

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="gap-0 px-0 py-0">
        <Link
          className="flex h-12 items-center justify-center border-b"
          href="/"
        >
          <BrandIcon alt="Brand" />
        </Link>
      </SidebarHeader>
      <SidebarContent>
        {groups.map((group) => (
          <NavMain
            items={group.items}
            key={group.labelKey}
            label={tManage(group.labelKey)}
          />
        ))}
      </SidebarContent>
      <SidebarFooter>
        <NavUser isSuperAdmin user={user} />
      </SidebarFooter>
    </Sidebar>
  )
}
