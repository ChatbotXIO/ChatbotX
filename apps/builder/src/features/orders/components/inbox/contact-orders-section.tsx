"use client"

import { type UseQueryResult, useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { SectionQueryState } from "@/features/contacts/components/section-query-state"
import { orpc } from "@/lib/orpc/query"
import type { StoreCurrencyFormat } from "../../lib/order-money"
import type { OrderDetailResource } from "../../schema/public"
import { ContactOrderCard } from "./contact-order-card"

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
