import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { ArrowLeftIcon } from "lucide-react"
import Link from "next/link"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AppBreadcrumb } from "@/components/app-breadcrumb"
import { findWebhook } from "@/features/webhooks/queries"
import { WebhookDeliveryHistory } from "@/features/webhooks/webhook-delivery-history"
import { WebhookPageHeader } from "@/features/webhooks/webhook-page-header"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"

export default async function WebhookDeliveriesPage({
  params,
}: {
  params: Promise<{ workspaceId: string; id: string }>
}) {
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await params)
  if (!data) {
    notFound()
  }
  const { workspaceId, id } = data
  const { targetWorkspaceMember } = await requireWorkspacePermission(
    workspaceId,
    "webhooks",
  )
  const webhook = await findWebhook({ workspaceId, id })
  if (!webhook) {
    notFound()
  }
  const t = await getTranslations()
  const editorHref = `/space/${workspaceId}/webhooks/${id}/edit`

  return (
    <div className="flex flex-col gap-4">
      <AppBreadcrumb
        items={[
          {
            label: t("webhooks.title"),
            href: `/space/${workspaceId}/webhooks`,
          },
          { label: webhook.name, href: editorHref },
          { label: t("webhooks.history.title"), href: "" },
        ]}
      />
      <Card pageFrame>
        <WebhookPageHeader
          action={
            <Link
              className="inline-flex items-center gap-1 text-sm hover:underline"
              href={editorHref}
            >
              <ArrowLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
              {t("webhooks.history.back")}
            </Link>
          }
          description={t("webhooks.history.description")}
          title={webhook.name}
        />
        <CardContent>
          <WebhookDeliveryHistory
            canInspect={hasWorkspacePermission(
              targetWorkspaceMember.permissions,
              "superAdmin",
            )}
            webhookId={id}
            workspaceId={workspaceId}
          />
        </CardContent>
      </Card>
    </div>
  )
}
