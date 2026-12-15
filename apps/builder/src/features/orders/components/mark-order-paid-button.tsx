"use client"

import {
  isExternalStoreSource,
  isManuallySettledPaymentMethod,
  type OrderSource,
  type OrderStatus,
  type PaymentMethod,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useQueryClient } from "@tanstack/react-query"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import { orpc } from "@/lib/orpc/query"
import { markOrderPaidAction } from "../actions/inbox-order.action"

type MarkOrderPaidButtonProps = {
  workspaceId: string
  order: {
    id: string
    source: OrderSource
    status: OrderStatus
    paymentMethod: PaymentMethod
    paymentStatus: string
  }
}

/** "Mark as paid" for a cash-on-delivery or bank-transfer order, as `orders.markPaid`. */
export function MarkOrderPaidButton({
  workspaceId,
  order,
}: MarkOrderPaidButtonProps) {
  const t = useTranslations("orders")
  const router = useRouter()
  const queryClient = useQueryClient()
  const markPaid = useAction(
    markOrderPaidAction.bind(null, workspaceId, order.id),
    {
      onSuccess: async ({ data }) => {
        toast.success(
          data?.purchase.status === "submitted"
            ? t("inboxPanel.paidAndPurchaseSent")
            : t("inboxPanel.paidMarked"),
        )
        await queryClient.invalidateQueries({
          queryKey: orpc.ordersAPI.listContactOrdersAPI.key(),
        })
        router.refresh()
      },
      onError: toastActionError(t("inboxPanel.markPaidError")),
    },
  )

  const canMarkPaid =
    !isExternalStoreSource(order.source) &&
    isManuallySettledPaymentMethod(order.paymentMethod) &&
    order.paymentStatus === "unpaid" &&
    order.status !== "cancelled"
  if (!canMarkPaid) {
    return null
  }

  return (
    <div className="flex justify-center print:hidden">
      <Button
        disabled={markPaid.isPending}
        onClick={() => markPaid.execute()}
        variant="outline"
      >
        {t("inboxPanel.markPaid")}
      </Button>
    </div>
  )
}
