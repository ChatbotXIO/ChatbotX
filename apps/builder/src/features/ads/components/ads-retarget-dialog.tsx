"use client"

import { perChannelIntegrationIds } from "@chatbotx.io/business/ads-conversion/channel-fields"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import {
  type AdsEligibleChannelType,
  adsEligibleChannelTypes,
} from "@chatbotx.io/utils/channel"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY } from "@/features/ads-campaign/lib/tool-channels"
import { orpc } from "@/lib/orpc/query"
import { retargetAdAction } from "../actions/retarget"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"
import { adAccountItems } from "../lib/ad-account-items"
import { zonedRangeInstants } from "../lib/ads-date-key"

type AudienceMode = "create" | "existing"
/** The ad the dialog was opened for; both null for the whole report. */
export type RetargetDialogState = {
  adId: string | null
  adName: string | null
} | null

/**
 * The Retarget dialog's state, closed whenever the report scope it was opened
 * for (channel, selected inboxes, whether the selection is usable) changes: an
 * open dialog never keeps a channel or an inbox set the filters no longer have.
 */
export function useRetargetDialogState(scope: {
  channel?: AdsEligibleChannelType
  inboxIds: readonly string[]
  selectionEmpty: boolean
}) {
  const state = useState<RetargetDialogState>(null)
  const setDialog = state[1]
  const scopeKey = `${scope.channel ?? ""}|${scope.inboxIds.join(",")}|${scope.selectionEmpty}`
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is the trigger
  useEffect(() => setDialog(null), [scopeKey, setDialog])
  return state
}

export function RetargetAudienceDialog({
  channel: pageChannel,
  dialog,
  onOpenChange,
  inboxes,
  range,
  timezone,
  workspaceId,
}: {
  /** The channel the page is filtered to; absent under "All channels": the dialog then asks for one. */
  channel?: AdsEligibleChannelType
  dialog: RetargetDialogState
  onOpenChange: (open: boolean) => void
  /** The inboxes selected in the Inbox filter: the audience is built from them, never from more. */
  inboxes: readonly AdsInboxOption[]
  range: { from: string; to: string }
  /** The report's timezone: the range's days are read in it, the last one in full. */
  timezone: string
  workspaceId: string
}) {
  const t = useTranslations()
  const open = Boolean(dialog)
  const [audienceMode, setAudienceMode] = useState<AudienceMode>("create")
  const [adAccountId, setAdAccountId] = useState("")
  const [audienceName, setAudienceName] = useState("")
  const [customAudienceId, setCustomAudienceId] = useState("")
  const [pickedChannel, setPickedChannel] =
    useState<AdsEligibleChannelType | null>(null)
  // A concrete page channel is fixed; under "All channels" the user must pick one.
  const channel = pageChannel ?? pickedChannel
  // One selected inbox is used as is; several ask which one (required).
  const hasSeveralInboxes = inboxes.length > 1
  const [pickedInboxId, setPickedInboxId] = useState<string | null>(null)
  const integrationId = hasSeveralInboxes
    ? inboxes.find((inbox) => inbox.id === pickedInboxId)?.integrationId
    : inboxes[0]?.integrationId

  const adAccounts = useQuery(
    orpc.integrationFacebookAdsAPI.listAdAccounts.queryOptions({
      input: { workspaceId },
      enabled: open,
    }),
  )
  const accountItems = adAccountItems(adAccounts.data?.data ?? [])
  const customAudiences = useQuery(
    orpc.integrationFacebookAdsAPI.listCustomAudiences.queryOptions({
      input: { workspaceId, adAccountId: adAccountId || "" },
      enabled: open && Boolean(adAccountId),
    }),
  )

  const channelItems = adsEligibleChannelTypes.options.map((value) => ({
    value,
    label: t(MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY[value]),
  }))

  const suggestedName = useMemo(() => {
    if (!dialog) {
      return ""
    }
    const adLabel = dialog.adName ?? dialog.adId ?? t("ads.analytics.allAds")
    // Composed from parts rather than one ICU-templated string: a placeholder
    // template would have to exist byte-identically in every locale catalog,
    // while these parts are already translated individually.
    return [
      t("ads.analytics.retargetDialog.audiencePrefix"),
      t("ads.analytics.thoseWhoStartedConversation"),
      adLabel,
      range.to,
    ].join(" ")
  }, [dialog, range.to, t])

  useEffect(() => {
    if (!open) {
      return
    }
    setAudienceMode("create")
    setAudienceName(suggestedName)
    setCustomAudienceId("")
    setPickedChannel(null)
    setPickedInboxId(null)
  }, [open, suggestedName])

  useEffect(() => {
    if (adAccountId || !adAccounts.data?.data[0]) {
      return
    }
    setAdAccountId(adAccounts.data.data[0].id)
  }, [adAccountId, adAccounts.data])

  useEffect(() => {
    if (audienceMode !== "existing") {
      return
    }
    setCustomAudienceId(customAudiences.data?.data[0]?.id ?? "")
  }, [audienceMode, customAudiences.data])

  const retarget = useAction(retargetAdAction.bind(null, workspaceId), {
    onSuccess: () => {
      toast.success(t("ads.analytics.retargetDialog.success"))
      onOpenChange(false)
    },
    onError: ({ error }) => {
      toast.error(error.serverError ?? t("ads.analytics.retargetDialog.error"))
    },
  })

  const audienceReady =
    audienceMode === "create"
      ? Boolean(audienceName.trim())
      : Boolean(customAudienceId)
  const canSubmit =
    Boolean(dialog && adAccountId && channel) &&
    (!hasSeveralInboxes || Boolean(integrationId)) &&
    audienceReady

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("ads.analytics.retargetDialog.title")}</DialogTitle>
          <DialogDescription>
            {dialog ? t("ads.analytics.thoseWhoStartedConversation") : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          {dialog && !pageChannel ? (
            <div className="grid gap-2">
              <Label htmlFor="ads-retarget-channel">
                {t("ads.analytics.channelFilter.label")}
              </Label>
              <Select
                items={channelItems}
                onValueChange={(value) =>
                  setPickedChannel(value as AdsEligibleChannelType)
                }
                value={pickedChannel ?? ""}
              >
                <SelectTrigger className="w-full" id="ads-retarget-channel">
                  <SelectValue
                    placeholder={t("ads.analytics.retargetDialog.pickChannel")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {channelItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {hasSeveralInboxes ? (
            <div className="grid gap-2">
              <Label htmlFor="ads-retarget-inbox">
                {t("ads.analytics.inboxFilter.label")}
              </Label>
              <Select
                items={inboxes.map((inbox) => ({
                  label: inbox.name,
                  value: inbox.id,
                }))}
                onValueChange={(value) => setPickedInboxId(value as string)}
                value={pickedInboxId ?? ""}
              >
                <SelectTrigger className="w-full" id="ads-retarget-inbox">
                  <SelectValue
                    placeholder={t("ads.analytics.retargetDialog.pickInbox")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {inboxes.map((inbox) => (
                    <SelectItem key={inbox.id} value={inbox.id}>
                      {inbox.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="grid gap-2">
            <Label htmlFor="ads-retarget-ad-account">
              {t("facebookAds.fields.adAccount")}
            </Label>
            <Select
              items={accountItems}
              onValueChange={(value) => {
                setAdAccountId(value as string)
                setCustomAudienceId("")
              }}
              value={adAccountId}
            >
              <SelectTrigger
                className="w-full"
                disabled={adAccounts.isLoading || adAccounts.isError}
                id="ads-retarget-ad-account"
              >
                <SelectValue placeholder={t("facebookAds.fields.adAccount")} />
              </SelectTrigger>
              <SelectContent>
                {accountItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {adAccounts.isError && (
              <p className="text-destructive text-sm">
                {t("facebookAds.adAccounts.error")}
              </p>
            )}
          </div>

          <div className="flex gap-2">
            <Button
              onClick={() => setAudienceMode("create")}
              size="sm"
              type="button"
              variant={audienceMode === "create" ? "default" : "outline"}
            >
              {t("ads.analytics.retargetDialog.createAudience")}
            </Button>
            <Button
              onClick={() => setAudienceMode("existing")}
              size="sm"
              type="button"
              variant={audienceMode === "existing" ? "default" : "outline"}
            >
              {t("ads.analytics.retargetDialog.useExistingAudience")}
            </Button>
          </div>

          {audienceMode === "create" ? (
            <div className="grid gap-2">
              <Label htmlFor="ads-retarget-audience-name">
                {t("ads.analytics.retargetDialog.audienceName")}
              </Label>
              <Input
                id="ads-retarget-audience-name"
                onChange={(event) => setAudienceName(event.target.value)}
                value={audienceName}
              />
            </div>
          ) : (
            <div className="grid gap-2">
              <Label htmlFor="ads-retarget-custom-audience">
                {t("facebookAds.fields.customAudience")}
              </Label>
              <Select
                items={(customAudiences.data?.data ?? []).map((audience) => ({
                  label: audience.name ?? audience.id,
                  value: audience.id,
                }))}
                onValueChange={(value) => setCustomAudienceId(value as string)}
                value={customAudienceId}
              >
                <SelectTrigger
                  className="w-full"
                  disabled={
                    !adAccountId ||
                    customAudiences.isLoading ||
                    customAudiences.isError
                  }
                  id="ads-retarget-custom-audience"
                >
                  <SelectValue
                    placeholder={t("facebookAds.fields.customAudience")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {(customAudiences.data?.data ?? []).map((audience) => (
                    <SelectItem key={audience.id} value={audience.id}>
                      {audience.name ?? audience.id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {customAudiences.isError && (
                <p className="text-destructive text-sm">
                  {t("facebookAds.customAudiences.error")}
                </p>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            disabled={!canSubmit || retarget.isPending}
            onClick={() => {
              if (!(dialog && channel)) {
                return
              }
              retarget.execute({
                segment: "conversations",
                adId: dialog.adId,
                channel,
                ...perChannelIntegrationIds(channel, integrationId),
                ...zonedRangeInstants(range, timezone),
                adAccountId,
                ...(audienceMode === "create"
                  ? { audienceName }
                  : { customAudienceId }),
              })
            }}
            type="button"
          >
            {t("ads.analytics.retargetDialog.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
