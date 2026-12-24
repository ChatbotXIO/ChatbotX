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
import { SmsConnect } from "./components/sms-connect"
import { SmsDisconnect } from "./components/sms-disconnect"
import type { listIntegrationSmsChannels } from "./queries"

type SmsManageProps = {
  canCreate?: boolean
  workspaceId: string
  promises: Promise<[Awaited<ReturnType<typeof listIntegrationSmsChannels>>]>
}

export function SmsManage({
  canCreate = true,
  workspaceId,
  promises,
}: SmsManageProps) {
  const [{ data: smsChannels }] = use(promises)
  const t = useTranslations()

  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end gap-2">
        <AddChannelButton
          canCreate={canCreate}
          label={t("fields.sms.label")}
          render={
            <SmsConnect workspaceId={workspaceId}>
              <Button size="sm" variant="secondary">
                <PlusCircleIcon className="h-4 w-4" />
                {t("actions.addFeature", { feature: t("fields.sms.label") })}
              </Button>
            </SmsConnect>
          }
        />
      </div>

      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("fields.name.label")}</TableHead>
              <TableHead>{t("channels.sms.phoneNumber")}</TableHead>
              <TableHead className="w-40" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {smsChannels.map((channel) => (
              <TableRow key={channel.id}>
                <TableCell>
                  <div className="flex items-center gap-2">
                    {channel.name}
                    <InboxContactCountCell inboxId={channel.inboxId} />
                  </div>
                </TableCell>
                <TableCell>{channel.phoneNumber}</TableCell>
                <TableCell className="w-40">
                  <div className="flex justify-end gap-2">
                    <ChannelHealthSheet inboxId={channel.inboxId} />
                    <SmsDisconnect integrationId={channel.id} />
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {smsChannels.length === 0 && (
              <TableRow>
                <TableCell colSpan={3}>{t("analytics.noData")}</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
