"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import type { AdsEligibleChannelType } from "@chatbotx.io/utils/channel"
import { EllipsisIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"
import { buildWhatsappRetargetHref } from "../lib/build-whatsapp-retarget-href"

export interface ChannelRowAction {
  href: (input: {
    /** Absent = every ad of the range (the page's header action). */
    adId?: string
    /** The inbox the action is for; absent = every inbox of the channel. */
    integrationId?: string
    range: { from: string; to: string }
    workspaceId: string
  }) => string
  labelKey: string
}

/** Channel-specific row actions, keyed by the page's channel filter: only the channels that have one are listed. */
export const CHANNEL_ROW_ACTIONS: Partial<
  Record<AdsEligibleChannelType, ChannelRowAction>
> = {
  whatsapp: {
    labelKey: "ads.performance.rowActions.whatsappBroadcast",
    href: ({ adId, integrationId, range, workspaceId }) =>
      buildWhatsappRetargetHref({
        workspaceId,
        adId,
        range,
        integrationWhatsappId: integrationId,
      }),
  },
}

/**
 * The channel action as menu items: one item for the whole channel or the one
 * selected inbox, a submenu with one item per inbox when several are selected
 * (it never acts on an inbox outside the selection).
 */
function renderChannelAction(input: {
  action: ChannelRowAction
  adId?: string
  inboxes: readonly AdsInboxOption[]
  label: string
  range: { from: string; to: string }
  workspaceId: string
}): React.ReactNode {
  const { action, adId, inboxes, label, range, workspaceId } = input
  const linkFor = (integrationId?: string) => (
    <Link href={action.href({ adId, integrationId, range, workspaceId })} />
  )
  if (inboxes.length > 1) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {inboxes.map((inbox) => (
            <DropdownMenuItem
              key={inbox.id}
              render={linkFor(inbox.integrationId)}
            >
              {inbox.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    )
  }
  return (
    <DropdownMenuItem render={linkFor(inboxes[0]?.integrationId)}>
      {label}
    </DropdownMenuItem>
  )
}

/** The "..." menu of one ad row: Retarget, the channel action, then `children` (more items). Only actions the row can do are passed: none is drawn disabled. */
export function AdRowMenu({
  adId,
  broadcastAction,
  children,
  inboxes,
  name,
  onRetarget,
  range,
  workspaceId,
}: {
  /** The ad the channel action targets; absent = no channel action (the network cannot do it). */
  adId?: string
  /** The channel action to offer; absent when the member cannot use it or the channel has none. */
  broadcastAction?: ChannelRowAction
  children?: React.ReactNode
  /** The inboxes selected in the Inbox filter: the channel action only targets these. */
  inboxes: readonly AdsInboxOption[]
  /** What the menu button names for assistive tech. */
  name: string
  /** Offered when Retarget can run; absent otherwise. */
  onRetarget?: () => void
  range: { from: string; to: string }
  workspaceId: string
}) {
  const t = useTranslations()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("ads.performance.rowActions.menuAria", { name })}
            size="icon"
            variant="ghost"
          />
        }
      >
        <EllipsisIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-max">
        {onRetarget ? (
          <DropdownMenuItem onClick={onRetarget}>
            {t("ads.analytics.retarget")}
          </DropdownMenuItem>
        ) : null}
        {broadcastAction && adId
          ? renderChannelAction({
              action: broadcastAction,
              adId,
              inboxes,
              label: t(broadcastAction.labelKey),
              range,
              workspaceId,
            })
          : null}
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
