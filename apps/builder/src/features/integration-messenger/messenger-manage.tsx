"use client"

import type { MessengerConnectedWith } from "@chatbotx.io/database/partials"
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
import { useSearchParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { use } from "react"
import { TokenRefreshErrorIcon } from "@/components/token-refresh-error-icon"
import { AddChannelButton } from "@/features/inboxes/components/add-channel-button"
import { ChannelHealthSheet } from "@/features/inboxes/components/channel-health/channel-health-sheet"
import { InboxContactCountCell } from "@/features/inboxes/components/inbox-contact-count"
import { useChannelConnectError } from "@/hooks/use-channel-connect-error"
import { useChannelReconnectResult } from "@/hooks/use-channel-reconnect-result"
import { MessengerDisconnect } from "./components/messenger-disconnect"
import { MessengerOwnAppWebhook } from "./components/messenger-own-app-webhook"
import {
  MessengerTokenActions,
  UPDATE_TOKEN_PARAM,
} from "./components/messenger-token-actions"
import type { listIntegrationMessengers } from "./queries"

/** How a Messenger Page was connected: the System User badge, or plain Facebook login. */
function MessengerConnectedWithBadge({
  connectedWith,
}: {
  connectedWith: MessengerConnectedWith
}) {
  const t = useTranslations()

  if (connectedWith === "system_user") {
    return <Badge variant="secondary">{t("messenger.systemUser.badge")}</Badge>
  }
  return (
    <span className="text-muted-foreground text-sm">
      {t("messenger.systemUser.connectedWithFacebookLogin")}
    </span>
  )
}

type MessengerManageProps = {
  canCreate?: boolean
  /** Whether Messenger can be connected at all (`canConnectMessenger`). */
  isEnabled: boolean
  workspaceId: string
  promises: Promise<[Awaited<ReturnType<typeof listIntegrationMessengers>>]>
}

export function MessengerManage({
  canCreate = true,
  isEnabled,
  workspaceId,
  promises,
}: MessengerManageProps) {
  const [{ data: integrationMessengers }] = use(promises)
  const t = useTranslations()
  // A reconnect of a System User Page cannot log in: it lands here to paste a new token instead.
  const updateTokenId = useSearchParams().get(UPDATE_TOKEN_PARAM)

  useChannelConnectError("messenger")
  useChannelReconnectResult()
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
          href={`/channels/create?workspaceId=${workspaceId}&channel=messenger`}
          label={t("fields.messenger.label")}
        />
      </div>

      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("fields.name.label")}</TableHead>
              <TableHead>
                {t("messenger.systemUser.connectedWithLabel")}
              </TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {integrationMessengers.map((integrationMessenger) => (
              <TableRow key={integrationMessenger.id}>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-2">
                      {integrationMessenger.tokenRefreshError && (
                        <TokenRefreshErrorIcon
                          message={integrationMessenger.tokenRefreshError}
                        />
                      )}
                      {integrationMessenger.name}
                    </div>
                    <InboxContactCountCell
                      inboxId={integrationMessenger.inboxId}
                    />
                  </div>
                </TableCell>
                <TableCell>
                  <MessengerConnectedWithBadge
                    connectedWith={integrationMessenger.connectedWith}
                  />
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap justify-end gap-2">
                    <ChannelHealthSheet inboxId={integrationMessenger.inboxId}>
                      <MessengerOwnAppWebhook
                        appId={integrationMessenger.appId}
                        workspaceId={workspaceId}
                      />
                    </ChannelHealthSheet>
                    <MessengerTokenActions
                      integrationMessenger={integrationMessenger}
                      openUpdateByDefault={
                        updateTokenId === integrationMessenger.id
                      }
                    />
                    <Button size="sm" variant="secondary">
                      <Link
                        href={`/space/${workspaceId}/messengers/${integrationMessenger.id}/edit`}
                      >
                        {t("actions.manage")}
                      </Link>
                    </Button>
                    <MessengerDisconnect
                      integrationMessenger={integrationMessenger}
                    />
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {integrationMessengers.length === 0 && (
              <TableRow>
                <TableCell colSpan={3}>No data</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
