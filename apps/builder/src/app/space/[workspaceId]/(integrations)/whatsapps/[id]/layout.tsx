import { getTranslations } from "next-intl/server"
import type { ReactNode } from "react"
import { AppBreadcrumb } from "@/components/app-breadcrumb"
import { WhatsappSettingTabs } from "@/features/integration-whatsapp/components/whatsapp-setting-tabs"
import { resolveMemberGuardedWorkspace } from "@/lib/auth/require-workspace-permission"

type LayoutProps = {
  children: ReactNode
  params: Promise<{ workspaceId: string; id: string }>
}

export default async function WhatsappLayout({
  children,
  params,
}: LayoutProps) {
  const t = await getTranslations()
  const { workspaceId, canManage } = await resolveMemberGuardedWorkspace(params)

  return (
    <>
      <AppBreadcrumb
        items={[
          {
            label: t("channels.title"),
            // The channels list is super-admin only; members see plain text.
            href: canManage ? `/space/${workspaceId}/settings/channels` : "",
          },
          { label: t("fields.whatsapp.label"), href: "" },
        ]}
      />
      <WhatsappSettingTabs canManage={canManage} />

      <div>{children}</div>
    </>
  )
}
