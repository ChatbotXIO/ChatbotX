"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { useTranslations } from "next-intl"
import { ChannelHealthSheet } from "@/features/inboxes/components/channel-health/channel-health-sheet"
import { InboxContactCountCell } from "@/features/inboxes/components/inbox-contact-count"
import type { ApiResource } from "../schema/resource"
import { ApiDisconnect } from "./api-disconnect"
import { RotateTokenButton } from "./rotate-token-button"

export function ApiCredentialsCard({ api }: { api: ApiResource }) {
  const t = useTranslations()

  let statusLabel = t("fields.api.status.disconnected")
  if (api.connected) {
    statusLabel = api.enabled
      ? t("fields.api.status.enabled")
      : t("fields.api.status.disabled")
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium" title={api.name}>
            {api.name}
          </span>
          <InboxContactCountCell inboxId={api.inboxId} />
        </div>
        <Badge variant={api.connected && api.enabled ? "default" : "secondary"}>
          {statusLabel}
        </Badge>
      </div>

      <div className="flex flex-col gap-1 text-muted-foreground text-sm">
        <span>
          {t("fields.api.token")}: <code>{api.tokenPrefix}••••••••</code>
        </span>
        <span>
          {t("fields.api.callbackUrl.label")}:{" "}
          {api.callbackUrl ?? t("fields.api.callbackUrl.notSet")}
        </span>
      </div>

      <div className="flex justify-end gap-2">
        <ChannelHealthSheet inboxId={api.inboxId} />
        {api.connected && <RotateTokenButton id={api.id} />}
        <ApiDisconnect api={api} />
      </div>
    </div>
  )
}
