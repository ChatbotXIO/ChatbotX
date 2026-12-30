"use client"

import type { TiktokEventsConnectionView } from "@chatbotx.io/business"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useEffect, useId, useState } from "react"
import { toast } from "sonner"
import { updateTiktokOrderPurchaseAction } from "../actions/tiktok-events.action"

type OrderPurchaseSwitchesProps = {
  workspaceId: string
  connection: TiktokEventsConnectionView
  /** False in a support session: the switches are shown, not changed. */
  canManage: boolean
}

type OrderPurchaseSettings = Pick<
  TiktokEventsConnectionView,
  "orderPurchaseEnabled" | "sendAllOrders"
>

/** Whether confirmed, paid Inbox orders are reported to the pixel; each switch saves on its own. */
export function OrderPurchaseSwitches({
  workspaceId,
  connection,
  canManage,
}: OrderPurchaseSwitchesProps) {
  const t = useTranslations("tiktokEvents")
  const router = useRouter()
  const purchaseId = useId()
  const allOrdersId = useId()
  const saved: OrderPurchaseSettings = {
    orderPurchaseEnabled: connection.orderPurchaseEnabled,
    sendAllOrders: connection.sendAllOrders,
  }
  const [settings, setSettings] = useState(saved)
  // A refresh with other saved values replaces the local ones. Not a `key`
  // remount, which would drop the keyboard focus after every save.
  const { orderPurchaseEnabled, sendAllOrders } = connection
  useEffect(() => {
    setSettings({ orderPurchaseEnabled, sendAllOrders })
  }, [orderPurchaseEnabled, sendAllOrders])
  const save = useAction(
    updateTiktokOrderPurchaseAction.bind(null, workspaceId),
    {
      onSuccess: () => {
        toast.success(t("saved"))
        router.refresh()
      },
      onError: ({ error }) => {
        setSettings(saved)
        toast.error(error.serverError ?? t("saveFailed"))
      },
    },
  )
  const change = (patch: Partial<OrderPurchaseSettings>) => {
    setSettings((current) => ({ ...current, ...patch }))
    save.execute(patch)
  }
  const disabled = !(canManage && connection.connected) || save.isPending
  const enabled = connection.connected && settings.orderPurchaseEnabled

  return (
    <div className="flex max-w-xl flex-col gap-3 rounded-lg border p-3">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor={purchaseId}>{t("orders.title")}</Label>
          <p className="text-muted-foreground text-xs">
            {t("orders.description")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {save.isPending ? (
            <Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
          ) : null}
          <Switch
            checked={enabled}
            disabled={disabled}
            id={purchaseId}
            onCheckedChange={(orderPurchaseEnabled) =>
              change({ orderPurchaseEnabled })
            }
          />
        </div>
      </div>
      <div className="flex items-center justify-between gap-4">
        <Label className="font-normal" htmlFor={allOrdersId}>
          {t("orders.sendAllOrders")}
        </Label>
        <Switch
          checked={connection.connected && settings.sendAllOrders}
          disabled={disabled || !enabled}
          id={allOrdersId}
          onCheckedChange={(sendAllOrders) => change({ sendAllOrders })}
        />
      </div>
    </div>
  )
}
