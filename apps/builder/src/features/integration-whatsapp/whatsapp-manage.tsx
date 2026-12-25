"use client"

import type { WhatsappCredentialPublic } from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { use } from "react"
import type { z } from "zod"
import { TokenRefreshErrorIcon } from "@/components/token-refresh-error-icon"
import { resolveConnectionStatusNotice } from "@/features/connections/lib/status-message"
import { AddChannelButton } from "@/features/inboxes/components/add-channel-button"
import { ChannelHealthSheet } from "@/features/inboxes/components/channel-health/channel-health-sheet"
import { InboxContactCountCell } from "@/features/inboxes/components/inbox-contact-count"
import { InboxMarkReadOnOutboundSwitch } from "@/features/inboxes/components/inbox-mark-read-on-outbound-switch"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { useChannelConnectError } from "@/hooks/use-channel-connect-error"
import { WhatsappManualWebhook } from "./components/whatsapp-manual-webhook"
import { WhatsappReconnectButton } from "./components/whatsapp-reconnect-button"
import { useWhatsappSessionToast } from "./hooks/use-whatsapp-session-toast"
import type { WhatsappSessionResult } from "./libs/session-result"
import type {
  listIntegrationWhatsapps,
  listManualWhatsappWebhookSetups,
} from "./queries"
import type { whatsappReconnectResultSchema } from "./schema"
import { WhatsappDisconnectDialog } from "./whatsapp-disconnect-dialog"

type WhatsappManageProps = {
  initialReconnectResult?: WhatsappSessionResult<
    z.infer<typeof whatsappReconnectResultSchema>
  >
  canCreate?: boolean
  isEnabled: boolean
  workspaceId: string
  promises: Promise<[Awaited<ReturnType<typeof listIntegrationWhatsapps>>]>
  settings: WhatsappCredentialPublic | null
  /** Manual numbers' webhook values, by integration id; empty unless the person is a superAdmin. */
  manualWebhooks?: Awaited<ReturnType<typeof listManualWhatsappWebhookSetups>>
}

export function WhatsappManage({
  initialReconnectResult,
  canCreate = true,
  isEnabled,
  workspaceId,
  promises,
  settings,
  manualWebhooks = {},
}: WhatsappManageProps) {
  const [{ data: integrationWhatsapps }] = use(promises)
  const t = useTranslations()
  const invalidateInboxes = useInvalidateInboxes()
  useWhatsappSessionToast(initialReconnectResult, {
    successMessage: t("ads.connectAccounts.reconnectSuccess"),
    onChanged: invalidateInboxes,
  })

  useChannelConnectError("whatsapp")

  if (!isEnabled) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground text-sm">
          {t("messages.needToAddSettings")}
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end gap-2">
        <AddChannelButton
          canCreate={canCreate}
          href={`/channels/create?channel=whatsapp&workspaceId=${workspaceId}`}
          label={t("fields.whatsapp.label")}
        />
      </div>

      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("fields.name.label")}</TableHead>
              <TableHead>{t("connectionStatus.column")}</TableHead>
              <TableHead>{t("inboxes.markReadOnOutbound.label")}</TableHead>
              <TableHead className="w-[200px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {integrationWhatsapps.map((integrationWhatsapp) => {
              const notice = resolveConnectionStatusNotice(
                integrationWhatsapp.inbox?.connection,
              )
              return (
                <TableRow key={integrationWhatsapp.id}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-2">
                        {integrationWhatsapp.tokenRefreshError && (
                          <TokenRefreshErrorIcon
                            message={integrationWhatsapp.tokenRefreshError}
                          />
                        )}
                        {integrationWhatsapp.inbox?.name}
                      </div>
                      <InboxContactCountCell
                        inboxId={integrationWhatsapp.inboxId}
                      />
                    </div>
                  </TableCell>
                  <TableCell>
                    {notice && (
                      <Badge
                        variant={
                          notice.canReconnect ? "destructive" : "secondary"
                        }
                      >
                        {t(notice.messageKey)}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <InboxMarkReadOnOutboundSwitch
                      inboxId={integrationWhatsapp.inboxId}
                      workspaceId={workspaceId}
                    />
                  </TableCell>
                  <TableCell className="w-[200px]">
                    <div className="flex justify-end gap-2">
                      <ChannelHealthSheet inboxId={integrationWhatsapp.inboxId}>
                        <WhatsappManualWebhook
                          setup={manualWebhooks[integrationWhatsapp.id]}
                        />
                      </ChannelHealthSheet>
                      {notice?.canReconnect &&
                        !integrationWhatsapp.isManual && (
                          <WhatsappReconnectButton
                            integrationWhatsappId={integrationWhatsapp.id}
                            settings={settings}
                            workspaceId={workspaceId}
                          />
                        )}
                      <Button size="sm" variant="secondary">
                        <Link
                          href={`/space/${workspaceId}/whatsapps/${integrationWhatsapp.id}/useful-links`}
                        >
                          {t("actions.manage")}
                        </Link>
                      </Button>
                      <WhatsappDisconnectDialog
                        integrationWhatsappId={integrationWhatsapp.id}
                        workspaceId={workspaceId}
                      />
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
            {integrationWhatsapps.length === 0 && (
              <TableRow>
                <TableCell colSpan={4}>{t("messages.noData")}</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
