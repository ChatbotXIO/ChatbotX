import { ecommerceSettingsService } from "@chatbotx.io/business"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AppBreadcrumb } from "@/components/app-breadcrumb"

import { findWebhook } from "@/features/webhooks/queries"
import { WebhookEditor } from "@/features/webhooks/webhook-editor"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"

export default async function UpdateWebhookPage({
  params,
}: {
  params: Promise<{ workspaceId: string; id: string }>
}) {
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await params)
  if (!data) {
    return notFound()
  }

  const { workspaceId, id } = data
  const { targetWorkspaceMember } = await requireWorkspacePermission(
    workspaceId,
    "webhooks",
  )
  const webhook = await findWebhook({ workspaceId, id })
  if (!webhook) {
    return notFound()
  }

  const storeSource = await ecommerceSettingsService.storeSource(workspaceId)

  const t = await getTranslations()

  return (
    <div className="flex flex-col gap-4 pb-20">
      <AppBreadcrumb
        items={[
          {
            label: t("webhooks.title"),
            href: `/space/${workspaceId}/webhooks`,
          },
          { label: webhook.name, href: "" },
        ]}
      />
      <WebhookEditor
        canManageSecret={hasWorkspacePermission(
          targetWorkspaceMember.permissions,
          "superAdmin",
        )}
        storeSource={storeSource}
        webhook={webhook}
        workspaceId={workspaceId}
      />
    </div>
  )
}
