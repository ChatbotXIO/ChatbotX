"use client"

import type { ClickToMessageConnection } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ArrowLeftIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { InboxPageAvatar } from "@/features/inboxes/components/inbox-page-avatar"
import { useInboxAvatars } from "@/features/inboxes/hooks/use-inbox-avatars"
import { MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY } from "../lib/tool-channels"
import {
  buildMessagingAdsDashboardPath,
  buildMessagingAdsToolPath,
} from "../lib/tool-path"
import { MessagingAdsBox } from "./messaging-ads-box"

/** One account's Click-to-Message Ads: its identity, the ads box and the way to its statistics. `row` is an eligible integration (never `unsupported`). */
export function MessagingAdsDetail({
  row,
  workspaceId,
}: {
  row: ClickToMessageConnection
  workspaceId: string
}) {
  const t = useTranslations()
  const avatar =
    useInboxAvatars(workspaceId, [row.inboxId]).get(row.inboxId)?.avatar ?? null

  return (
    <div className="flex flex-col gap-4">
      <Link
        className={cn(
          buttonVariants({ variant: "link" }),
          "h-auto w-fit gap-1 p-0 has-[>svg]:px-0",
        )}
        href={buildMessagingAdsToolPath({ workspaceId })}
      >
        <ArrowLeftIcon aria-hidden="true" className="rtl:rotate-180" />
        {t("clickToMessageAds.list.backToList")}
      </Link>
      <div className="flex min-w-0 items-center gap-3">
        <InboxPageAvatar avatar={avatar} channel={row.channel} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-semibold text-lg">{row.label}</span>
          <span className="truncate text-muted-foreground text-xs">
            {t(MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY[row.channel])}
          </span>
        </span>
      </div>
      <MessagingAdsBox
        channel={row.channel}
        initialConnectionState={{
          connected: row.status === "connected",
          reconnectNeeded: row.status === "reconnectRequired",
        }}
        integrationId={row.integrationId}
        workspaceId={workspaceId}
      />
      <p className="text-muted-foreground text-sm">
        {t("adsCampaign.box.emptyDashboardNote")}{" "}
        <Link
          className={cn(
            buttonVariants({ variant: "link" }),
            "h-auto p-0 align-baseline",
          )}
          href={buildMessagingAdsDashboardPath({
            workspaceId,
            channel: row.channel,
            inboxId: row.inboxId,
          })}
        >
          {t("clickToMessageAds.dashboardCta")}
        </Link>
      </p>
    </div>
  )
}
