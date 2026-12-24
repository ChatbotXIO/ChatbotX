"use client"

import type { StoreSource } from "@chatbotx.io/database/partials"
import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Card } from "@chatbotx.io/ui/components/ui/card"
import { HistoryIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import type { WebhookWithConditions } from "./schema"
import UpdateWebhookForm from "./update-webhook-form"
import { WebhookPageHeader } from "./webhook-page-header"
import { WebhookSecurityCard } from "./webhook-security-card"
import { WebhookStatusBanner } from "./webhook-status-banner"

type WebhookEditorProps = {
  workspaceId: string
  webhook: WebhookWithConditions
  storeSource?: StoreSource
  /** Whether the member is a workspace admin (may see and rotate the signing secret). */
  canManageSecret: boolean
}

/** One webhook's settings page; what was sent lives on its own delivery history route, like inbound webhooks' request log. */
export function WebhookEditor({
  workspaceId,
  webhook,
  storeSource,
  canManageSecret,
}: WebhookEditorProps) {
  const t = useTranslations()
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <WebhookPageHeader
          action={
            <Link
              className={buttonVariants({ variant: "outline" })}
              href={`/space/${workspaceId}/webhooks/${webhook.id}/deliveries`}
            >
              <HistoryIcon aria-hidden className="size-4" />
              {t("webhooks.history.title")}
            </Link>
          }
          description={t("webhooks.editorDescription")}
          title={webhook.name}
        />
      </Card>
      <WebhookStatusBanner webhook={webhook} workspaceId={workspaceId} />
      <UpdateWebhookForm
        storeSource={storeSource}
        webhook={webhook}
        workspaceId={workspaceId}
      />
      <WebhookSecurityCard
        canManage={canManageSecret}
        webhookId={webhook.id}
        workspaceId={workspaceId}
      />
    </div>
  )
}
