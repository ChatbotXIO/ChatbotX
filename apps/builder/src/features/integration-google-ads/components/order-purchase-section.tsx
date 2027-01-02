"use client"

import type { GoogleAdsOrderPurchaseView } from "@chatbotx.io/business"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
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
import { useEffect, useId, useState } from "react"
import { toast } from "sonner"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import { updateGoogleAdsOrderPurchaseAction } from "../actions/update-order-purchase.action"
import { useInvalidateGoogleAds } from "../hooks/use-invalidate-google-ads"
import { SettingsSection } from "./settings-section"

type OrderPurchaseSectionProps = {
  workspaceId: string
  orderPurchase: GoogleAdsOrderPurchaseView
  /** False in a support session: the setting is shown, not changed. */
  canManage: boolean
}

/** Whether confirmed, paid Inbox orders are reported, and to which conversion action. */
export const OrderPurchaseSection = ({
  workspaceId,
  orderPurchase,
  canManage,
}: OrderPurchaseSectionProps) => {
  const t = useTranslations()
  const router = useRouter()
  const invalidate = useInvalidateGoogleAds()
  const id = useId()
  const savedActionId =
    orderPurchase.conversionActionId ??
    orderPurchase.suggestedConversionActionId
  const [enabled, setEnabled] = useState(orderPurchase.enabled)
  const [conversionActionId, setConversionActionId] = useState(savedActionId)
  // A refresh with another saved setting replaces the draft. Not a `key`
  // remount, which would drop the keyboard focus after every save.
  useEffect(() => {
    setEnabled(orderPurchase.enabled)
    setConversionActionId(savedActionId)
  }, [orderPurchase.enabled, savedActionId])
  const save = useAction(
    updateGoogleAdsOrderPurchaseAction.bind(null, workspaceId),
    {
      onSuccess: async () => {
        toast.success(t("googleAds.orderPurchase.saved"))
        // Invalidate before the refresh: it never touches the QueryClient.
        await invalidate()
        router.refresh()
      },
      onError: toastActionError(t("googleAds.orderPurchase.saveError")),
    },
  )

  const items = orderPurchase.conversionActions.map((action) => ({
    value: action.id,
    label: action.category
      ? `${action.name} · ${action.category}`
      : action.name,
  }))
  const disabled = !(canManage && orderPurchase.accountReady) || save.isPending
  const changed =
    enabled !== orderPurchase.enabled || conversionActionId !== savedActionId

  return (
    <SettingsSection
      actions={
        <>
          {orderPurchase.accountReady ? null : (
            <Badge variant="outline">
              {t("googleAds.orderPurchase.notReady")}
            </Badge>
          )}
          <Switch
            aria-label={t("googleAds.orderPurchase.title")}
            checked={enabled}
            disabled={disabled}
            onCheckedChange={setEnabled}
          />
        </>
      }
      description={t("googleAds.orderPurchase.description")}
      title={t("googleAds.orderPurchase.title")}
    >
      <div className="flex flex-col gap-2">
        <Label className="font-normal" id={id}>
          {t("googleAds.orderPurchase.conversionAction")}
        </Label>
        <Select
          disabled={disabled || items.length === 0}
          items={items}
          onValueChange={(next) => {
            if (typeof next === "string") {
              setConversionActionId(next)
            }
          }}
          value={conversionActionId}
        >
          <SelectTrigger aria-labelledby={id} className="w-full max-w-md">
            <SelectValue
              placeholder={t(
                "googleAds.orderPurchase.conversionActionPlaceholder",
              )}
            />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">
          {t("googleAds.orderPurchase.hint")}
        </p>
      </div>
      <Button
        className="w-full sm:w-auto sm:self-start"
        disabled={disabled || !changed || (enabled && !conversionActionId)}
        onClick={() => save.execute({ enabled, conversionActionId })}
        type="button"
      >
        {save.isPending ? (
          <Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
        ) : null}
        {t("actions.save")}
      </Button>
    </SettingsSection>
  )
}
