"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { PlusCircleIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { use } from "react"
import { AddChannelButton } from "@/features/inboxes/components/add-channel-button"
import { ChannelHealthSheet } from "@/features/inboxes/components/channel-health/channel-health-sheet"
import { InboxContactCountCell } from "@/features/inboxes/components/inbox-contact-count"
import { InboxMarkReadOnOutboundSwitch } from "@/features/inboxes/components/inbox-mark-read-on-outbound-switch"
import { useChannelConnectError } from "@/hooks/use-channel-connect-error"
import { TelegramConnect } from "./components/telegram-connect"
import { TelegramDisconnect } from "./components/telegram-disconnect"
import type { listIntegrationTelegrams } from "./queries"

type TelegramManageProps = {
  canCreate?: boolean
  workspaceId: string
  promises: Promise<[Awaited<ReturnType<typeof listIntegrationTelegrams>>]>
}

export function TelegramManage({
  canCreate = true,
  workspaceId,
  promises,
}: TelegramManageProps) {
  const [{ data: integrationTelegrams }] = use(promises)
  const t = useTranslations()

  useChannelConnectError("telegram")

  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end gap-2">
        <AddChannelButton
          canCreate={canCreate}
          label={t("fields.telegram.label")}
          render={
            <TelegramConnect workspaceId={workspaceId}>
              <Button size="sm" variant="secondary">
                <PlusCircleIcon className="h-4 w-4" />
                {t("actions.addFeature", {
                  feature: t("fields.telegram.label"),
                })}
              </Button>
            </TelegramConnect>
          }
        />
      </div>

      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("fields.name.label")}</TableHead>
              <TableHead>{t("inboxes.markReadOnOutbound.label")}</TableHead>
              <TableHead className="w-50" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {integrationTelegrams.map((integrationTelegram) => (
              <TableRow key={integrationTelegram.id}>
                <TableCell>
                  <div className="flex items-center gap-2">
                    @{integrationTelegram.name}
                    <InboxContactCountCell
                      inboxId={integrationTelegram.inboxId}
                    />
                  </div>
                </TableCell>
                <TableCell>
                  <InboxMarkReadOnOutboundSwitch
                    inboxId={integrationTelegram.inboxId}
                    workspaceId={workspaceId}
                  />
                </TableCell>
                <TableCell className="w-50">
                  <div className="flex justify-end gap-2">
                    <ChannelHealthSheet inboxId={integrationTelegram.inboxId} />
                    <TelegramDisconnect
                      integrationTelegram={integrationTelegram}
                    />
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {integrationTelegrams.length === 0 && (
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
