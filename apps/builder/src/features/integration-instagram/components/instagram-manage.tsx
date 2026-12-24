"use client"

import type { InstagramCredentialPublic } from "@chatbotx.io/database/partials"
import type { InstagramLoginType } from "@chatbotx.io/integration-instagram/apis/login-type"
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
import { TokenRefreshErrorIcon } from "@/components/token-refresh-error-icon"
import { ChannelHealthSheet } from "@/features/inboxes/components/channel-health/channel-health-sheet"
import { InboxContactCountCell } from "@/features/inboxes/components/inbox-contact-count"
import { useChannelConnectError } from "@/hooks/use-channel-connect-error"
import { useChannelReconnectResult } from "@/hooks/use-channel-reconnect-result"
import type { listIntegrationInstagrams } from "../queries"
import { AddInstagramDialog } from "./add-instagram-dialog"
import { InstagramDisconnect } from "./instagram-disconnect"
import { InstagramReconnect } from "./instagram-reconnect"

type InstagramManageProps = {
  canCreate?: boolean
  publicConfig: InstagramCredentialPublic | null
  /** The logins the credential offers (`availableInstagramLoginTypes`). */
  loginTypes: readonly InstagramLoginType[]
  workspaceId: string
  promises: Promise<[Awaited<ReturnType<typeof listIntegrationInstagrams>>]>
}

export function InstagramManage({
  canCreate = true,
  publicConfig,
  loginTypes,
  workspaceId,
  promises,
}: InstagramManageProps) {
  const [{ data: integrationInstagrams }] = use(promises)
  const t = useTranslations()

  useChannelConnectError("instagram")
  useChannelReconnectResult()

  if (!publicConfig?.clientId) {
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
        <AddInstagramDialog
          canCreate={canCreate}
          loginTypes={loginTypes}
          workspaceId={workspaceId}
        />
      </div>

      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("fields.name.label")}</TableHead>
              <TableHead className="w-50" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {integrationInstagrams.map((integrationInstagram) => (
              <TableRow key={integrationInstagram.id}>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-2">
                      {integrationInstagram.tokenRefreshError && (
                        <TokenRefreshErrorIcon
                          message={integrationInstagram.tokenRefreshError}
                        />
                      )}
                      {integrationInstagram.name}
                    </div>
                    <InboxContactCountCell
                      inboxId={integrationInstagram.inboxId}
                    />
                  </div>
                </TableCell>
                <TableCell className="w-50">
                  <div className="flex justify-end gap-2">
                    <ChannelHealthSheet
                      inboxId={integrationInstagram.inboxId}
                    />
                    <InstagramReconnect
                      integrationInstagram={integrationInstagram}
                    />
                    <Button size="sm" variant="secondary">
                      <Link
                        href={`/space/${workspaceId}/instagrams/${integrationInstagram.id}/edit`}
                      >
                        {t("actions.manage")}
                      </Link>
                    </Button>
                    <InstagramDisconnect
                      integrationInstagram={integrationInstagram}
                    />
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {integrationInstagrams.length === 0 && (
              <TableRow>
                <TableCell colSpan={2}>No data</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
