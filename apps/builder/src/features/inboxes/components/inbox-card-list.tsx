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
import type { InboxContactCounts } from "../lib/contact-counts"
import { InboxContactCount } from "./inbox-contact-count"
import { InboxIcon } from "./inbox-icon"
import InboxNewCard from "./inbox-new-card"

type InboxCardListProps = {
  workspaceId: string
  allowAddNew?: boolean
  blocked?: boolean
  /** Why creation is blocked; picks the create-card copy. Defaults to the plan/trial message. */
  reason?: BlockReason | null
  inboxes: ListInboxesResponse["data"]
  contactCounts: InboxContactCounts
}

export function InboxCardList({
  workspaceId,
  allowAddNew = true,
  blocked = false,
  reason,
  inboxes,
  contactCounts,
}: InboxCardListProps) {
  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
      {inboxes.map((inbox) => (
        <BaseInboxCard
          contactCount={contactCounts[inbox.id] ?? 0}
          inbox={inbox}
          key={inbox.id}
        />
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
  contactCount,
}: {
  inbox: ListInboxesResponse["data"][number]
  contactCount: number
}) {
  const t = useTranslations()
  const { appUrl } = useTenantSettings()
  // Channels with no public chat link (threads, api) still get a card — only
  // the QR/test action needs a link, so hiding the whole card dropped a
  // connected inbox from the dashboard entirely.
  const link = buildInboxLink(appUrl, inbox as InboxWithIntegrations)

  return (
    <Card className="py-3">
      {/* Fixed columns: the name takes the free space and truncates, so the
          contact count always sits in the same spot whatever the name length. */}
      <CardContent className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 px-4">
        <InboxIcon channel={inbox.channel as ChannelType} label={inbox.name} />
        <InboxContactCount count={contactCount} />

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
