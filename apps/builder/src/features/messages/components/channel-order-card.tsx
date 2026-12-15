"use client"

import type { MessageChannelOrderEntity } from "@chatbotx.io/sdk"
import { ReceiptTextIcon } from "lucide-react"
import { useTranslations } from "next-intl"

/**
 * An order created in the channel's own inbox, as the channel described it.
 * Only the amount text and the title exist; its status lives in that app.
 */
export function ChannelOrderCard({
  order,
}: {
  order: MessageChannelOrderEntity
}) {
  const t = useTranslations("messages.channelOrder")

  return (
    <div className="mt-1 flex items-start gap-2 rounded-md border bg-muted/50 p-2">
      <ReceiptTextIcon
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-semibold text-sm">
          {t("title", { amountText: order.amountText })}
        </span>
        {order.title && (
          <span className="wrap-break-word text-sm">{order.title}</span>
        )}
        <span className="text-muted-foreground text-xs">{t("note")}</span>
      </div>
    </div>
  )
}
