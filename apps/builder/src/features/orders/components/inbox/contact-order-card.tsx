"use client"

import {
  isExternalStoreSource,
  isManuallySettledPaymentMethod,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import {
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  MoreHorizontalIcon,
  PencilIcon,
} from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import {
  formatOrderMoney,
  type StoreCurrencyFormat,
} from "../../lib/order-money"
import type { OrderDetailResource } from "../../schema/public"
import { OrderPaymentBadge } from "../order-payment-badge"
import { OrderStatusBadge } from "../order-status-badge"
import { EditOrderDetailsDialog } from "./edit-order-details-dialog"
import { useContactOrderActions } from "./use-contact-order-actions"

/** The next moves an order card offers in its menu, after Confirm. */
const MENU_TRANSITIONS = {
  pending: [],
  accepted: ["shipped", "concluded"],
  shipped: ["concluded"],
  concluded: [],
  cancelled: [],
} as const

/** One order: its summary, details and what can be done to it from the Inbox. */
export function ContactOrderCard({
  workspaceId,
  order,
  store,
  defaultOpen,
}: {
  workspaceId: string
  /** The newest order starts open; older ones show their one-line summary. */
  defaultOpen: boolean
  order: OrderDetailResource
  store: StoreCurrencyFormat
}) {
  const t = useTranslations("orders")
  const format = useFormatter()
  const [editing, setEditing] = useState(false)
  const { transition, cancel, markPaid, isPending, refresh } =
    useContactOrderActions({
      workspaceId,
      order,
      onPhoneRequired: () => setEditing(true),
    })

  const external = isExternalStoreSource(order.source)
  const canConfirm = !external && order.status === "pending"
  const canCancel =
    !external &&
    (order.status === "pending" ||
      order.status === "accepted" ||
      order.status === "shipped")
  const canMarkPaid =
    !external &&
    isManuallySettledPaymentMethod(order.paymentMethod) &&
    order.paymentStatus === "unpaid" &&
    order.status !== "pending" &&
    order.status !== "cancelled"
  const canEdit =
    !external && order.status !== "concluded" && order.status !== "cancelled"
  const menuMoves = external ? [] : MENU_TRANSITIONS[order.status]
  const address = [
    order.shippingAddress?.line1,
    order.shippingAddress?.city,
    order.shippingAddress?.state,
  ]
    .filter(Boolean)
    .join(", ")

  return (
    <Collapsible
      className="grid gap-2 rounded-md border bg-card p-2.5 text-sm"
      defaultOpen={defaultOpen}
      render={<article />}
    >
      <header className="flex items-center gap-1">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-start outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180" />
          <span className="shrink-0 font-semibold">
            {t("orderNumber", { number: order.number })}
          </span>
          <OrderStatusBadge status={order.status} />
          <span className="ms-auto truncate font-semibold tabular-nums">
            {formatOrderMoney(order.total, order.currency, store)}
          </span>
        </CollapsibleTrigger>
        {canEdit ? (
          <Button
            aria-label={t("inboxPanel.edit")}
            className="size-7"
            onClick={() => setEditing(true)}
            size="icon"
            type="button"
            variant="ghost"
          >
            <PencilIcon />
          </Button>
        ) : null}
        <Button
          aria-label={t("inboxPanel.viewOrder")}
          className="size-7"
          nativeButton={false}
          render={
            <Link
              href={`/space/${workspaceId}/orders/${order.id}`}
              target="_blank"
            />
          }
          size="icon"
          variant="ghost"
        >
          <ExternalLinkIcon />
        </Button>
      </header>

      <CollapsibleContent className="grid gap-2">
        <div className="grid gap-1">
          <div className="flex justify-between gap-2">
            <span className="truncate">{order.customerName ?? "—"}</span>
            <span
              className={
                order.customerPhone ? "text-primary" : "text-muted-foreground"
              }
            >
              {order.customerPhone ?? t("inboxPanel.noPhone")}
            </span>
          </div>
          <p className="text-muted-foreground">
            {order.items
              .map((item) =>
                [
                  `${item.name}${item.variantLabel ? ` (${item.variantLabel})` : ""}`,
                  `× ${item.quantity}`,
                ].join(" "),
              )
              .join(", ")}
          </p>
          <div className="flex justify-end">
            <OrderPaymentBadge order={order} showMethod={false} />
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground text-xs">
            <dt>{t("fields.paymentMethod")}</dt>
            <dd className="text-end">
              {t(`paymentMethods.${order.paymentMethod}`)}
            </dd>
            <dt>{t("inboxPanel.createdAt")}</dt>
            <dd className="text-end">
              {format.dateTime(new Date(order.createdAt), {
                dateStyle: "short",
                timeStyle: "short",
              })}
            </dd>
            {address ? (
              <>
                <dt>{t("inboxPanel.shipTo")}</dt>
                <dd className="text-end">{address}</dd>
              </>
            ) : null}
          </dl>
        </div>

        {canConfirm || canMarkPaid || canCancel || menuMoves.length > 0 ? (
          <footer className="flex flex-wrap items-center gap-1.5">
            {canConfirm ? (
              <Button
                disabled={isPending}
                onClick={() => transition.execute({ to: "accepted" })}
                size="sm"
                type="button"
              >
                <CheckIcon />
                {t("inboxPanel.confirm")}
              </Button>
            ) : null}
            {canMarkPaid ? (
              <Button
                disabled={isPending}
                onClick={() => markPaid.execute()}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("inboxPanel.markPaid")}
              </Button>
            ) : null}
            <span className="flex-1" />
            {menuMoves.length > 0 || canCancel ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      aria-label={t("inboxPanel.moreActions")}
                      className="size-8"
                      disabled={isPending}
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <MoreHorizontalIcon />
                    </Button>
                  }
                />
                <DropdownMenuContent align="end">
                  {menuMoves.map((next) => (
                    <DropdownMenuItem
                      key={next}
                      onClick={() => transition.execute({ to: next })}
                    >
                      {t(`transitions.${next}`)}
                    </DropdownMenuItem>
                  ))}
                  {canCancel ? (
                    <DropdownMenuItem
                      onClick={() => cancel.execute({ message: null })}
                      variant="destructive"
                    >
                      {t("transitions.cancelled")}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </footer>
        ) : null}
        {!external && order.status === "pending" ? (
          <p className="text-muted-foreground text-xs">
            {t("inboxPanel.confirmHint")}
          </p>
        ) : null}
      </CollapsibleContent>

      <EditOrderDetailsDialog
        onOpenChange={setEditing}
        onSaved={refresh}
        open={editing}
        order={order}
        workspaceId={workspaceId}
      />
    </Collapsible>
  )
}
