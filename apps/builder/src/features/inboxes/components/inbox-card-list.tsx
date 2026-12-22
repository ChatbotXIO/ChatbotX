"use client"

import type { ListInboxesResponse } from "@chatbotx.io/business"
import { buildInboxLink } from "@chatbotx.io/business/utils"
import type { ChannelType } from "@chatbotx.io/database/partials"
import type { InboxWithIntegrations } from "@chatbotx.io/database/types"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { useTranslations } from "next-intl"
import { memo } from "react"
import { ScanQRCodeDialog } from "@/features/qr-codes/scan-qrcode"
import { useTenantSettings } from "@/features/tenant"
import type { BlockReason } from "@/lib/quota-metrics"
import { InboxIcon } from "./inbox-icon"
import InboxNewCard from "./inbox-new-card"

type InboxCardListProps = {
  workspaceId: string
  allowAddNew?: boolean
  blocked?: boolean
  /** Why creation is blocked; picks the create-card copy. Defaults to the plan/trial message. */
  reason?: BlockReason | null
  inboxes: ListInboxesResponse["data"]
}

export function InboxCardList({
  workspaceId,
  allowAddNew = true,
  blocked = false,
  reason,
  inboxes,
}: InboxCardListProps) {
  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
      {inboxes.map((inbox) => (
        <BaseInboxCard inbox={inbox} key={inbox.id} />
      ))}

      {allowAddNew && (
        <InboxNewCard
          blocked={blocked}
          reason={reason}
          workspaceId={workspaceId}
        />
      )}
    </div>
  )
}

const BaseInboxCard = memo(function BaseInboxCard({
  inbox,
}: {
  inbox: ListInboxesResponse["data"][number]
}) {
  const t = useTranslations()
  const { appUrl } = useTenantSettings()
  // Channels with no public chat link (threads, api) still get a card — only
  // the QR/test action needs a link, so hiding the whole card dropped a
  // connected inbox from the dashboard entirely.
  const link = buildInboxLink(appUrl, inbox as InboxWithIntegrations)

  return (
    <Card className="py-3">
      <CardContent className="flex flex-wrap items-center justify-between gap-2 px-4">
        <InboxIcon channel={inbox.channel as ChannelType} label={inbox.name} />

        {link ? (
          <ScanQRCodeDialog
            link={link}
            title={t("actions.connectFeature", {
              feature: inbox.name,
            })}
            triggerName={t("actions.testNow")}
          />
        ) : null}
      </CardContent>
    </Card>
  )
})
