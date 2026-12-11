"use client"

import type { GoogleAdsOrderPurchaseView } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { updateGoogleAdsOrderSettingsAction } from "../actions/update-order-settings.action"
import { useInvalidateGoogleAds } from "../hooks/use-invalidate-google-ads"
import { NoticeAlert } from "./notice-alert"
import { SettingsSection } from "./settings-section"

type OrderPurchaseSectionProps = {
  workspaceId: string
  orderPurchase: GoogleAdsOrderPurchaseView
}

/** Inbox orders: report a confirmed, paid order to one conversion action. */
export const OrderPurchaseSection = ({
  workspaceId,
  orderPurchase,
}: OrderPurchaseSectionProps) => {
  const t = useTranslations("googleAds.orderPurchase")
  const router = useRouter()
  const invalidate = useInvalidateGoogleAds()
  const [enabled, setEnabled] = useState(orderPurchase.enabled)
  const [conversionActionId, setConversionActionId] = useState<string | null>(
    orderPurchase.conversionActionId ??
      orderPurchase.suggestedConversionActionId,
  )
  const save = useAction(
    updateGoogleAdsOrderSettingsAction.bind(null, workspaceId),
    {
      onSuccess: async () => {
        toast.success(t("saved"))
        await invalidate()
        router.refresh()
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("saveFailed"))
      },
    },
  )

  const items = orderPurchase.conversionActions.map((action) => ({
    value: action.id,
    label: action.category
      ? `${action.name} · ${action.category}`
      : action.name,
  }))
  const isDirty =
    enabled !== orderPurchase.enabled ||
    conversionActionId !== orderPurchase.conversionActionId
  const canSave = !(enabled && !conversionActionId) && isDirty

  return (
    <SettingsSection description={t("description")} title={t("title")}>
      {orderPurchase.accountReady ? null : (
        <NoticeAlert role="status" tone="warning">
          {t("accountNotReady")}
        </NoticeAlert>
      )}
      <div className="flex items-center justify-between gap-4">
        <Label className="font-normal" htmlFor="google-ads-order-enabled">
          {t("enabled")}
        </Label>
        <Switch
          checked={enabled}
          disabled={!orderPurchase.accountReady}
          id="google-ads-order-enabled"
          onCheckedChange={(value) => setEnabled(value === true)}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label className="font-normal">{t("conversionAction")}</Label>
        <Select
          items={items}
          onValueChange={(next) => {
            if (typeof next === "string") {
              setConversionActionId(next)
            }
          }}
          value={conversionActionId}
        >
          <SelectTrigger
            aria-label={t("conversionAction")}
            className="w-full max-w-md"
            disabled={items.length === 0}
          >
            <SelectValue placeholder={t("conversionActionPlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">{t("hint")}</p>
      </div>
      <div>
        <Button
          disabled={!canSave || save.isPending}
          onClick={() => save.execute({ enabled, conversionActionId })}
          type="button"
        >
          {save.isPending ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : null}
          {t("save")}
        </Button>
      </div>
    </SettingsSection>
  )
}
