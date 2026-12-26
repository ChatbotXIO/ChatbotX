"use client"

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { mapWithConcurrency } from "@chatbotx.io/utils"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangleIcon,
  HandshakeIcon,
  Loader2Icon,
  PlusIcon,
  UnplugIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { DisconnectIntegrationDialog } from "@/features/common/components/disconnect-integration-dialog"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { connectPartnershipAdsAction } from "../actions/connect.action"
import { useMessagingAdsConnection } from "../hooks/use-messaging-ads-connection"
import { MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY } from "../lib/tool-channels"
import type { MessagingAdInsightResource } from "../schema/resource"
import type { MessagingAdsInsightsDatePreset } from "../schema/wizard"
import { CampaignListTable } from "./campaign-list-table"
import { CreateAdWizardDialog } from "./create-ad-wizard/create-ad-wizard-dialog"
import type { WizardMessagingAdChannel } from "./create-ad-wizard/wizard-form-schema"
import { PartnershipAdDialog } from "./partnership-ad-dialog"

const INSIGHTS_DATE_PRESETS: MessagingAdsInsightsDatePreset[] = [
  "maximum",
  "last_30d",
  "last_7d",
]
const DEFAULT_INSIGHTS_DATE_PRESET: MessagingAdsInsightsDatePreset = "maximum"

type AdAccountAdIdsGroup = { adAccountId: string; adIds: string[] }

// Must not exceed the insights endpoint's `adIds` cap
// (`messagingAdsInsightsRequest` `.max(500)` in `../schema/wizard.ts`): an
// account with more created ads than this is split into multiple requests so
// the automatic insights load never fails input validation (which would
// silently blank every performance cell).
const MAX_INSIGHTS_AD_IDS_PER_REQUEST = 500

// Insights requests in flight at once: one per ad account (chunk), each a
// Meta call on the same token, so a box spanning many accounts never fans out
// unbounded against Meta's per-token rate limits.
const INSIGHTS_REQUEST_CONCURRENCY = 3

type MessagingAdsInsights = {
  byAdId: Map<string, MessagingAdInsightResource>
  /** Some (not all) insights requests failed: their ads show no figures. */
  isPartial: boolean
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

/**
 * Groups the list's rows by `adAccountId` — Meta's `/insights` endpoint is
 * scoped to ONE ad account per call, so a box whose ads span more than one ad
 * account (every ad account is picked per-ad in the wizard, so this is
 * possible though uncommon) needs one insights call per distinct account,
 * still never one call per AD. Each account's ad ids are further chunked to
 * `MAX_INSIGHTS_AD_IDS_PER_REQUEST` so a very large account stays within the
 * endpoint's input cap. Rows without a `metaAdId` yet (still a local draft,
 * never created on Meta) have nothing to fetch insights for.
 */
function groupAdIdsByAdAccount(
  rows: { adAccountId: string; metaAdId: string | null }[],
): AdAccountAdIdsGroup[] {
  const byAccount = new Map<string, string[]>()
  for (const row of rows) {
    if (!row.metaAdId) {
      continue
    }
    const adIds = byAccount.get(row.adAccountId) ?? []
    adIds.push(row.metaAdId)
    byAccount.set(row.adAccountId, adIds)
  }
  return [...byAccount.entries()].flatMap(([adAccountId, adIds]) =>
    chunk(adIds, MAX_INSIGHTS_AD_IDS_PER_REQUEST).map((chunkedAdIds) => ({
      adAccountId,
      adIds: chunkedAdIds,
    })),
  )
}

type ConnectionState = {
  connected: boolean
  reconnectNeeded: boolean
}

type Props = {
  workspaceId: string
  channel: WizardMessagingAdChannel
  integrationId: string
  /** Server-fetched initial connection state — resolved by the Click to Message Ads page (`ads/(section)/click-to-message/page.tsx`). */
  initialConnectionState: ConnectionState
}

const CHANNEL_LABEL_KEY: Record<
  WizardMessagingAdChannel,
  { title: string; description: string }
> = {
  whatsapp: {
    title: "adsCampaign.box.ctwa.title",
    description: "adsCampaign.box.ctwa.description",
  },
  messenger: {
    title: "adsCampaign.box.ctm.title",
    description: "adsCampaign.box.ctm.description",
  },
  instagram: {
    title: "adsCampaign.box.ctid.title",
    description: "adsCampaign.box.ctid.description",
  },
}

export function MessagingAdsBox({
  workspaceId,
  channel,
  integrationId,
  initialConnectionState,
}: Props) {
  const t = useTranslations()
  const [wizardOpen, setWizardOpen] = useState(false)
  const [partnershipOpen, setPartnershipOpen] = useState(false)
  const { execute: reconnectPartnership, isPending: isReconnecting } =
    useAction(
      connectPartnershipAdsAction.bind(null, workspaceId, integrationId),
      {
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
    )
  const [disconnectOpen, setDisconnectOpen] = useState(false)
  const [datePreset, setDatePreset] = useState<MessagingAdsInsightsDatePreset>(
    DEFAULT_INSIGHTS_DATE_PRESET,
  )
  const labelKeys = CHANNEL_LABEL_KEY[channel]
  const connectionLabel = t("ads.connections.joinedLabel", {
    first: t("clickToMessageAds.title"),
    second: t(MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY[channel]),
  })
  const queryClient = useQueryClient()

  const listInput = { workspaceId, channel, integrationId }
  const list = useQuery(
    orpc.adsCampaignAPI.listMessagingAds.queryOptions({
      input: listInput,
      enabled: initialConnectionState.connected,
    }),
  )

  // Insights load via a SEPARATE query (and thus a separate API call) from
  // the list above, so the list itself renders immediately and performance
  // data fills in once it arrives — never joined into `listMessagingAds`.
  // Only enabled once the list has resolved AND has at least one row with a
  // `metaAdId` (an ad actually created on Meta) to fetch insights for.
  const insightGroups = useMemo(
    () => groupAdIdsByAdAccount(list.data?.data ?? []),
    [list.data],
  )
  const insightGroupsKey = insightGroups
    .map((group) => `${group.adAccountId}:${[...group.adIds].sort().join(",")}`)
    .join("|")
  const insights = useQuery({
    queryKey: [
      ...orpc.adsCampaignAPI.getMessagingAdsInsights.key(),
      { workspaceId, channel, integrationId, datePreset, insightGroupsKey },
    ],
    queryFn: async (): Promise<MessagingAdsInsights> => {
      const results = await mapWithConcurrency(
        insightGroups,
        INSIGHTS_REQUEST_CONCURRENCY,
        (group) =>
          client.adsCampaignAPI.getMessagingAdsInsights({
            workspaceId,
            channel,
            integrationId,
            adAccountId: group.adAccountId,
            adIds: group.adIds,
            datePreset,
          }),
      )
      const failed = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      )
      // Every request failed: fail the query so TanStack retries it.
      const [firstFailure] = failed
      if (firstFailure && failed.length === results.length) {
        throw firstFailure.reason
      }
      const byAdId = new Map<string, MessagingAdInsightResource>()
      for (const result of results) {
        if (result.status === "fulfilled") {
          for (const item of result.value.data) {
            byAdId.set(item.adId, item)
          }
        }
      }
      return { byAdId, isPartial: failed.length > 0 }
    },
    enabled: insightGroups.length > 0,
  })
  const invalidateList = () =>
    queryClient.invalidateQueries({
      queryKey: orpc.adsCampaignAPI.listMessagingAds.key({
        input: listInput,
      }),
    })

  const { connect, isConnecting, disconnect, isDisconnecting } =
    useMessagingAdsConnection({
      workspaceId,
      channel,
      integrationId,
      onDisconnected: () => setDisconnectOpen(false),
    })

  // Show a spinner ONLY during a genuine load — the first list/insights fetch,
  // or a date-preset change (a fresh insights key with no cache). Never on
  // TanStack's background refetch (`isFetching` on focus/reconnect), which
  // would read as "always loading". Data otherwise refreshes itself: the
  // default `refetchOnWindowFocus` covers focus, and every
  // create/publish/pause/delete invalidates the list query explicitly
  // (`invalidateList`).
  const isLoading = list.isLoading || insights.isLoading
  // A connection that must be reconnected can still be removed.
  const hasConnection =
    initialConnectionState.connected || initialConnectionState.reconnectNeeded
  // The insights date range only means something once at least one ad
  // exists on Meta (same gate as the insights query above).
  const showDatePreset =
    initialConnectionState.connected && insightGroups.length > 0

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <CardTitle>{t(labelKeys.title)}</CardTitle>
            <CardDescription>{t(labelKeys.description)}</CardDescription>
          </div>
          {hasConnection && (
            // On phones the buttons wrap and stretch to the card's width, so the
            // rows line up instead of leaving ragged natural-width buttons.
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              {isLoading && (
                <Loader2Icon
                  aria-label={t("actions.loading")}
                  className="size-4 animate-spin text-muted-foreground"
                  role="status"
                />
              )}
              {initialConnectionState.connected && (
                <Button
                  className="flex-1 sm:flex-none"
                  onClick={() => setWizardOpen(true)}
                  size="sm"
                  type="button"
                >
                  <PlusIcon className="size-4" />
                  {t("adsCampaign.createCta")}
                </Button>
              )}
              {initialConnectionState.connected && channel === "instagram" && (
                <Button
                  className="flex-1 sm:flex-none"
                  onClick={() => setPartnershipOpen(true)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <HandshakeIcon className="size-4" />
                  {t("adsCampaign.partnership.cta")}
                </Button>
              )}
              {/* Outline, red text only: a solid red button out-shouted Create ad; the confirm dialog guards it. */}
              <Button
                className="flex-1 text-destructive hover:text-destructive sm:flex-none"
                onClick={() => setDisconnectOpen(true)}
                size="sm"
                type="button"
                variant="outline"
              >
                <UnplugIcon className="size-4" />
                {t("actions.disconnect")}
              </Button>
              <DisconnectIntegrationDialog
                description={t("ads.connections.disconnect.description", {
                  connection: connectionLabel,
                })}
                featureLabel={connectionLabel}
                isPending={isDisconnecting}
                onConfirm={disconnect}
                onOpenChange={setDisconnectOpen}
                open={disconnectOpen}
                showTrigger={false}
              />
            </div>
          )}
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {/* Once ads exist on Meta: the insights date range. */}
        {showDatePreset && (
          <div className="flex items-center justify-end gap-2">
            <span className="text-muted-foreground text-xs">
              {t("adsCampaign.insights.datePresetLabel")}
            </span>
            <Select
              items={INSIGHTS_DATE_PRESETS.map((preset) => ({
                label: t(`adsCampaign.insights.datePreset.${preset}`),
                value: preset,
              }))}
              onValueChange={(value) =>
                setDatePreset(value as MessagingAdsInsightsDatePreset)
              }
              value={datePreset}
            >
              <SelectTrigger className="w-auto" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INSIGHTS_DATE_PRESETS.map((preset) => (
                  <SelectItem key={preset} value={preset}>
                    {t(`adsCampaign.insights.datePreset.${preset}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {initialConnectionState.reconnectNeeded && (
          <Alert variant="warning">
            <AlertTriangleIcon />
            <AlertTitle>{t("adsCampaign.box.reconnectNeeded")}</AlertTitle>
            <AlertDescription>
              <Button
                disabled={isConnecting}
                onClick={connect}
                size="sm"
                variant="secondary"
              >
                {isConnecting && <Loader2Icon className="animate-spin" />}
                {t("adsCampaign.box.reconnectCta")}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {!hasConnection && (
          <Button
            className="self-start"
            disabled={isConnecting}
            onClick={connect}
            type="button"
          >
            {isConnecting && <Loader2Icon className="animate-spin" />}
            {t("adsCampaign.box.connectCta")}
          </Button>
        )}

        {initialConnectionState.connected &&
          (insights.isError || insights.data?.isPartial) && (
            <Alert variant="warning">
              <AlertTriangleIcon />
              <AlertDescription>
                {t("adsCampaign.insights.partialFailure")}
              </AlertDescription>
            </Alert>
          )}

        {initialConnectionState.connected && (
          <CampaignListTable
            insightsByAdId={insights.data?.byAdId}
            insightsLoading={insights.isLoading}
            onChanged={invalidateList}
            onReconnectPartnership={
              channel === "instagram" ? () => reconnectPartnership() : undefined
            }
            rows={list.data?.data ?? []}
            workspaceId={workspaceId}
          />
        )}
      </CardContent>

      {initialConnectionState.connected && channel === "instagram" && (
        <PartnershipAdDialog
          integrationId={integrationId}
          isReconnecting={isReconnecting}
          onCreated={invalidateList}
          onOpenChange={setPartnershipOpen}
          onReconnect={() => reconnectPartnership()}
          open={partnershipOpen}
          workspaceId={workspaceId}
        />
      )}

      {initialConnectionState.connected && (
        <CreateAdWizardDialog
          channel={channel}
          integrationId={integrationId}
          onCreated={invalidateList}
          onOpenChange={setWizardOpen}
          open={wizardOpen}
          workspaceId={workspaceId}
        />
      )}
    </Card>
  )
}
