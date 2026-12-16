"use client"

import type { ClickToMessageConnection } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import { Loader2Icon, SearchIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { parseAsString, parseAsStringLiteral, useQueryState } from "nuqs"
import { useState } from "react"
import { CONNECTION_STATUS_BADGE } from "@/features/ads/lib/connection-status-badge"
import { DisconnectIntegrationDialog } from "@/features/common/components/disconnect-integration-dialog"
import { ChoiceChips } from "@/features/conversions/components/choice-chips"
import { InboxPageAvatar } from "@/features/inboxes/components/inbox-page-avatar"
import { useInboxAvatars } from "@/features/inboxes/hooks/use-inbox-avatars"
import { StatusBadge } from "@/features/integration-google-ads/components/status-badge"
import { useMessagingAdsConnection } from "../hooks/use-messaging-ads-connection"
import { MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY } from "../lib/tool-channels"
import {
  buildMessagingAdsToolPath,
  MESSAGING_ADS_TOOL_CHANNEL_PARAM,
} from "../lib/tool-path"

const ALL_CHIP = "all"
const CHIPS = [ALL_CHIP, ...adsEligibleChannelTypes.options] as const

/** Where a member connects an Instagram account through Facebook. */
const connectViaFacebookPath = (workspaceId: string) =>
  `/channels/create?channel=instagram-facebook&workspaceId=${workspaceId}`

/** The accessible name of a row's action: its visible label, then the account it acts on. */
function useNamedAction(row: ClickToMessageConnection) {
  const t = useTranslations()
  return (
    labelKey:
      | "actions.connect"
      | "actions.disconnect"
      | "ads.overview.actions.reconnect"
      | "clickToMessageAds.list.manageAds"
      | "metaConversions.connectViaFacebook",
  ) =>
    t("ads.connections.joinedLabel", { first: t(labelKey), second: row.label })
}

function RowActions({
  row,
  workspaceId,
}: {
  row: ClickToMessageConnection
  workspaceId: string
}) {
  const t = useTranslations()
  const named = useNamedAction(row)
  const [disconnectOpen, setDisconnectOpen] = useState(false)
  const { connect, isConnecting, disconnect, isDisconnecting } =
    useMessagingAdsConnection({
      workspaceId,
      channel: row.channel,
      integrationId: row.integrationId,
      onDisconnected: () => setDisconnectOpen(false),
    })

  const connection = t("ads.connections.joinedLabel", {
    first: t("clickToMessageAds.title"),
    second: row.label,
  })
  const connectButton = (
    labelKey: "actions.connect" | "ads.overview.actions.reconnect",
  ) => (
    <Button
      aria-label={named(labelKey)}
      disabled={isConnecting}
      onClick={connect}
      size="sm"
      type="button"
    >
      {isConnecting ? <Loader2Icon className="animate-spin" /> : null}
      {t(labelKey)}
    </Button>
  )
  if (row.status === "notConnected") {
    return connectButton("actions.connect")
  }
  return (
    <>
      {row.status === "connected" ? (
        <Link
          aria-label={named("clickToMessageAds.list.manageAds")}
          className={buttonVariants({ size: "sm", variant: "outline" })}
          href={buildMessagingAdsToolPath({
            workspaceId,
            channel: row.channel,
            integrationId: row.integrationId,
          })}
        >
          {t("clickToMessageAds.list.manageAds")}
        </Link>
      ) : (
        connectButton("ads.overview.actions.reconnect")
      )}
      <Button
        aria-label={named("actions.disconnect")}
        onClick={() => setDisconnectOpen(true)}
        size="sm"
        type="button"
        variant="outline"
      >
        {t("actions.disconnect")}
      </Button>
      <DisconnectIntegrationDialog
        description={t("ads.connections.disconnect.description", {
          connection,
        })}
        featureLabel={connection}
        isPending={isDisconnecting}
        onConfirm={disconnect}
        onOpenChange={setDisconnectOpen}
        open={disconnectOpen}
        showTrigger={false}
      />
    </>
  )
}

/** One account: on a phone its status sits under the name, so the actions stay on screen. */
function AccountRow({
  avatar,
  isSuperAdmin,
  row,
  workspaceId,
}: {
  avatar: string | null
  isSuperAdmin: boolean
  row: ClickToMessageConnection
  workspaceId: string
}) {
  const t = useTranslations()
  const named = useNamedAction(row)
  const identity = (
    <>
      <InboxPageAvatar avatar={avatar} channel={row.channel} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-medium">{row.label}</span>
        <span className="truncate text-muted-foreground text-xs">
          {t(MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY[row.channel])}
        </span>
      </span>
    </>
  )
  const identityClassName = "flex min-w-0 items-center gap-3"

  let account = <span className={identityClassName}>{identity}</span>
  let status = (
    <span className="whitespace-normal text-muted-foreground text-sm">
      {t("clickToMessageAds.list.unsupported")}
    </span>
  )
  let actions = isSuperAdmin ? (
    <Link
      aria-label={named("metaConversions.connectViaFacebook")}
      className={buttonVariants({ size: "sm", variant: "outline" })}
      href={connectViaFacebookPath(workspaceId)}
    >
      {t("metaConversions.connectViaFacebook")}
    </Link>
  ) : null
  if (row.status !== "unsupported") {
    const badge = CONNECTION_STATUS_BADGE[row.status]
    account = (
      <Link
        className={identityClassName}
        href={buildMessagingAdsToolPath({
          workspaceId,
          channel: row.channel,
          integrationId: row.integrationId,
        })}
      >
        {identity}
      </Link>
    )
    status = <StatusBadge tone={badge.tone}>{t(badge.labelKey)}</StatusBadge>
    actions = <RowActions row={row} workspaceId={workspaceId} />
  }

  return (
    <TableRow>
      <TableCell className="max-w-36 sm:max-w-64">
        {account}
        <div className="mt-1.5 sm:hidden">{status}</div>
      </TableCell>
      <TableCell className="hidden sm:table-cell">{status}</TableCell>
      <TableCell className="w-px">
        <div className="flex flex-col items-end gap-2 sm:flex-row sm:items-center sm:justify-end">
          {actions}
        </div>
      </TableCell>
    </TableRow>
  )
}

/**
 * Every Click-to-Message Ads account of the workspace in one table (filter
 * chips by channel and a name search, both in the URL): connect, reconnect,
 * manage or disconnect from the row. The rows are all loaded, so filtering is
 * on the client.
 */
export function MessagingAdsList({
  isSuperAdmin,
  rows,
  workspaceId,
}: {
  isSuperAdmin: boolean
  rows: readonly ClickToMessageConnection[]
  workspaceId: string
}) {
  const t = useTranslations()
  const [channel, setChannel] = useQueryState(
    MESSAGING_ADS_TOOL_CHANNEL_PARAM,
    parseAsStringLiteral(adsEligibleChannelTypes.options),
  )
  const [search, setSearch] = useQueryState("q", parseAsString.withDefault(""))
  const avatarByInbox = useInboxAvatars(
    workspaceId,
    rows.map((row) => row.inboxId),
  )

  const needle = search.trim().toLowerCase()
  const visible = rows.filter(
    (row) =>
      (channel === null || row.channel === channel) &&
      row.label.toLowerCase().includes(needle),
  )
  const countOf = (chip: (typeof CHIPS)[number]) =>
    chip === ALL_CHIP
      ? rows.length
      : rows.filter((row) => row.channel === chip).length

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <ChoiceChips
          label={t("clickToMessageAds.list.filterLabel")}
          onChange={(value) => setChannel(value === ALL_CHIP ? null : value)}
          options={CHIPS.map((value) => ({
            value,
            label: t(
              value === ALL_CHIP
                ? "clickToMessageAds.list.all"
                : MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY[value],
            ),
            count: countOf(value),
          }))}
          value={channel ?? ALL_CHIP}
        />
        <div className="relative ms-auto w-full sm:w-64">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted-foreground"
          />
          <Input
            aria-label={t("clickToMessageAds.list.search")}
            className="ps-8"
            onChange={(event) => setSearch(event.target.value || null)}
            placeholder={t("clickToMessageAds.list.search")}
            value={search}
          />
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
          <p className="font-medium">{t("clickToMessageAds.list.noMatch")}</p>
          {channel && isSuperAdmin && needle === "" ? (
            <Link
              className={buttonVariants()}
              href={`/space/${workspaceId}/settings/channels/${channel}`}
            >
              {t("clickToMessageAds.empty.cta")}
            </Link>
          ) : null}
        </div>
      ) : (
        <div className="rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("clickToMessageAds.list.account")}</TableHead>
                <TableHead className="hidden sm:table-cell">
                  {t("fields.status.label")}
                </TableHead>
                <TableHead className="w-px whitespace-nowrap text-end">
                  {t("actions.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((row) => (
                <AccountRow
                  avatar={avatarByInbox.get(row.inboxId)?.avatar ?? null}
                  isSuperAdmin={isSuperAdmin}
                  key={`${row.channel}:${row.integrationId}`}
                  row={row}
                  workspaceId={workspaceId}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  )
}
