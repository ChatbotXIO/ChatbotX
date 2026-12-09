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
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  type UseQueryResult,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import {
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  MoreHorizontalIcon,
  PencilIcon,
} from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useId, useState } from "react"
import { toast } from "sonner"
import { SectionQueryState } from "@/features/contacts/components/section-query-state"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import { orpc } from "@/lib/orpc/query"
import {
  markOrderPaidAction,
  updateOrderDetailsAction,
} from "../../actions/inbox-order.action"
import {
  cancelOrderAction,
  transitionOrderAction,
} from "../../actions/transition-order.action"
import {
  formatOrderMoney,
  type StoreCurrencyFormat,
} from "../../lib/order-money"
import type { OrderDetailResource } from "../../schema/public"
import { OrderPaymentBadge } from "../order-payment-badge"
import { OrderStatusBadge } from "../order-status-badge"

/** The next moves an order card offers in its menu, after Confirm. */
const MENU_TRANSITIONS = {
  pending: [],
  accepted: ["shipped", "concluded"],
  shipped: ["concluded"],
  concluded: [],
  cancelled: [],
} as const

/** The customer's newest orders, each with what can be done to it from the Inbox. */
export function ContactOrdersSection({
  workspaceId,
  contactId,
}: {
  workspaceId: string
  contactId: string
}) {
  const t = useTranslations("orders")
  const orders = useQuery(
    orpc.ordersAPI.listContactOrdersAPI.queryOptions({
      input: { workspaceId, contactId },
    }),
  )
  const formContext = useQuery(
    orpc.ordersAPI.getOrderFormContextAPI.queryOptions({
      input: { workspaceId },
      staleTime: 60_000,
    }),
  )

  const count = orders.data?.data.length ?? 0

  return (
    <section className="grid gap-2">
      <h3 className="px-2 font-semibold text-sm">
        {t("inboxPanel.ordersTitle", { count })}
      </h3>
      <ContactOrdersBody
        formContext={formContext}
        orders={orders}
        workspaceId={workspaceId}
      />
    </section>
  )
}

/** Loading, empty, or the order cards. */
function ContactOrdersBody({
  workspaceId,
  orders,
  formContext,
}: {
  workspaceId: string
  orders: UseQueryResult<{ data: OrderDetailResource[] }>
  formContext: UseQueryResult<StoreCurrencyFormat>
}) {
  const t = useTranslations("orders")

  if (orders.isPending || orders.isError || !formContext.data) {
    return (
      <SectionQueryState
        isError={orders.isError || formContext.isError}
        isFetching={orders.isFetching || formContext.isFetching}
        isPending={orders.isPending || formContext.isPending}
        onRetry={() => Promise.all([orders.refetch(), formContext.refetch()])}
      />
    )
  }
  if (orders.data.data.length === 0) {
    return (
      <p className="px-2 text-muted-foreground text-sm">
        {t("inboxPanel.noOrders")}
      </p>
    )
  }

  return (
    <ul className="grid gap-2 px-2">
      {orders.data.data.map((order, index) => (
        <li key={order.id}>
          <ContactOrderCard
            defaultOpen={index === 0}
            order={order}
            store={formContext.data}
            workspaceId={workspaceId}
          />
        </li>
      ))}
    </ul>
  )
}

function ContactOrderCard({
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
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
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
          setEditing(true)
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
  const isPending =
    transition.isPending || cancel.isPending || markPaid.isPending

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

/** Corrects who the order is for and where it goes, as `orders.updateDetails`. */
function EditOrderDetailsDialog({
  workspaceId,
  order,
  open,
  onOpenChange,
  onSaved,
}: {
  workspaceId: string
  order: OrderDetailResource
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const t = useTranslations("orders")
  const fieldId = useId()
  const [name, setName] = useState(order.customerName ?? "")
  const [phone, setPhone] = useState(order.customerPhone ?? "")
  const [street, setStreet] = useState(order.shippingAddress?.line1 ?? "")
  const [city, setCity] = useState(order.shippingAddress?.city ?? "")
  const [state, setState] = useState(order.shippingAddress?.state ?? "")
  const save = useAction(
    updateOrderDetailsAction.bind(null, workspaceId, order.id),
    {
      onSuccess: () => {
        toast.success(t("inboxPanel.saved", { number: order.number }))
        onSaved()
        onOpenChange(false)
      },
      onError: toastActionError(t("inboxPanel.saveError")),
    },
  )
  const fields = [
    { key: "name", label: t("fields.name"), value: name, set: setName },
    { key: "phone", label: t("fields.phone"), value: phone, set: setPhone },
    { key: "street", label: t("fields.street"), value: street, set: setStreet },
    { key: "city", label: t("fields.city"), value: city, set: setCity },
    { key: "state", label: t("fields.state"), value: state, set: setState },
  ]

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("inboxPanel.editTitle", { number: order.number })}
          </DialogTitle>
        </DialogHeader>
        <div className="grid gap-3">
          {fields.map((field) => (
            <div className="grid gap-1.5" key={field.key}>
              <Label htmlFor={`${fieldId}-${field.key}`}>{field.label}</Label>
              <Input
                id={`${fieldId}-${field.key}`}
                onChange={(event) => field.set(event.target.value)}
                value={field.value}
              />
            </div>
          ))}
        </div>
        <DialogFooter>
          <DialogClose
            render={<Button variant="outline">{t("cancel")}</Button>}
          />
          <Button
            disabled={save.isPending}
            onClick={() =>
              save.execute({
                customerName: name.trim() || null,
                customerPhone: phone.trim() || null,
                shippingAddress:
                  street.trim() || city.trim() || state.trim()
                    ? {
                        line1: street.trim() || null,
                        city: city.trim() || null,
                        state: state.trim() || null,
                        zip: order.shippingAddress?.zip ?? null,
                        country: order.shippingAddress?.country ?? null,
                      }
                    : null,
              })
            }
          >
            {t("inboxPanel.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
