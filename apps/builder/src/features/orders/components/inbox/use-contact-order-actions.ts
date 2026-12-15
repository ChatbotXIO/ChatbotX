"use client"

import { useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import { orpc } from "@/lib/orpc/query"
import { markOrderPaidAction } from "../../actions/inbox-order.action"
import {
  cancelOrderAction,
  transitionOrderAction,
} from "../../actions/transition-order.action"
import type { OrderDetailResource } from "../../schema/public"

/**
 * What an Inbox order card can do to its order — move it, cancel it, mark it
 * paid — each refreshing the customer's order list once it lands.
 */
export function useContactOrderActions({
  workspaceId,
  order,
  onPhoneRequired,
}: {
  workspaceId: string
  order: Pick<OrderDetailResource, "id" | "customerPhone">
  /** Confirming needs a phone: called when one is missing, to ask for it. */
  onPhoneRequired: () => void
}) {
  const t = useTranslations("orders")
  const queryClient = useQueryClient()
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: orpc.ordersAPI.listContactOrdersAPI.key(),
    })

  const transition = useAction(
    transitionOrderAction.bind(null, workspaceId, order.id),
    {
      onSuccess: ({ input }) => {
        toast.success(
          input.to === "accepted"
            ? t("inboxPanel.confirmed")
            : t("statusUpdated"),
        )
        refresh()
      },
      onError: ({ error }) => {
        // A member's order is confirmed with a phone: open the form to add one.
        if (error.serverError && !order.customerPhone) {
          toast.error(t("inboxPanel.phoneRequired"))
          onPhoneRequired()
          return
        }
        toastActionError(t("statusUpdateError"))({ error })
      },
    },
  )
  const cancel = useAction(
    cancelOrderAction.bind(null, workspaceId, order.id),
    {
      onSuccess: () => {
        toast.success(t("statusUpdated"))
        refresh()
      },
      onError: toastActionError(t("statusUpdateError")),
    },
  )
  const markPaid = useAction(
    markOrderPaidAction.bind(null, workspaceId, order.id),
    {
      onSuccess: ({ data }) => {
        toast.success(
          data?.purchase.status === "submitted"
            ? t("inboxPanel.paidAndPurchaseSent")
            : t("inboxPanel.paidMarked"),
        )
        refresh()
      },
      onError: toastActionError(t("inboxPanel.markPaidError")),
    },
  )

  return {
    transition,
    cancel,
    markPaid,
    refresh,
    isPending: transition.isPending || cancel.isPending || markPaid.isPending,
  }
}
