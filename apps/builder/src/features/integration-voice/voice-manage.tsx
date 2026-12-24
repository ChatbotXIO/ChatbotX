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
import { AudioCodesEndpointCard } from "./components/audiocodes-endpoint-card"
import { VoiceConnect } from "./components/voice-connect"
import { VoiceDisconnect } from "./components/voice-disconnect"
import type { listIntegrationVoices } from "./queries"

type VoiceManageProps = {
  canCreate?: boolean
  workspaceId: string
  promises: Promise<[Awaited<ReturnType<typeof listIntegrationVoices>>]>
}

export function VoiceManage({
  canCreate = true,
  workspaceId,
  promises,
}: VoiceManageProps) {
  const [{ data: voiceChannels }] = use(promises)
  const t = useTranslations()

  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end gap-2">
        <AddChannelButton
          canCreate={canCreate}
          label={t("fields.voice.label")}
          render={
            <VoiceConnect workspaceId={workspaceId}>
              <Button size="sm" variant="secondary">
                <PlusCircleIcon className="h-4 w-4" />
                {t("actions.addFeature", { feature: t("fields.voice.label") })}
              </Button>
            </VoiceConnect>
          }
        />
      </div>

      {voiceChannels.some((channel) => channel.provider === "audiocodes") && (
        <AudioCodesEndpointCard workspaceId={workspaceId} />
      )}

      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("fields.name.label")}</TableHead>
              <TableHead>{t("channels.voice.phoneNumber")}</TableHead>
              <TableHead>{t("channels.voice.providerLabel")}</TableHead>
              <TableHead className="w-40" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {voiceChannels.map((channel) => (
              <TableRow key={channel.id}>
                <TableCell>
                  <div className="flex items-center gap-2">
                    {channel.name}
                    <InboxContactCountCell inboxId={channel.inboxId} />
                  </div>
                </TableCell>
                <TableCell>{channel.phoneNumber}</TableCell>
                <TableCell>
                  {channel.provider === "audiocodes"
                    ? t("channels.voice.providerAudioCodes")
                    : t("channels.voice.providerTwilio")}
                </TableCell>
                <TableCell className="w-40">
                  <div className="flex justify-end gap-2">
                    <ChannelHealthSheet inboxId={channel.inboxId} />
                    <VoiceDisconnect integrationId={channel.id} />
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {voiceChannels.length === 0 && (
              <TableRow>
                <TableCell colSpan={4}>{t("analytics.noData")}</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
