import { type SQL, sql } from "drizzle-orm"
import type { OrderAdSource } from "../partials/ecommerce"
import { contactReferralEventModel, type orderModel } from "../schema"

// LEAF module: only the schema and the partial enum, so the SQL can be
// rendered in a unit test without a database.

type OrderColumns = typeof orderModel

/**
 * An ad touch of the order's customer at or before the order was placed,
 * optionally of one provider. Correlated on the order row; served by the
 * `(workspaceId, contactId, occurredAt)` index of `ContactReferralEvent`.
 */
const adTouchBeforeOrder = (
  order: OrderColumns,
  provider: Exclude<OrderAdSource, "none"> | null,
): SQL => {
  const touch = contactReferralEventModel
  return sql`EXISTS (SELECT 1 FROM ${touch} WHERE ${touch.workspaceId} = ${order.workspaceId} AND ${touch.contactId} = ${order.contactId} AND ${touch.type} = 'ad' AND ${touch.occurredAt} <= ${order.createdAt}${
    provider ? sql` AND ${touch.provider} = ${provider}` : sql``
  })`
}

/**
 * The orders page / `orders.list` ad-source filter as one SQL condition: an
 * order matches when it matches any chosen source. `none` = no ad touch at
 * all before the order.
 */
export const orderAdSourceWhere = (
  order: OrderColumns,
  sources: readonly OrderAdSource[],
): SQL =>
  sql`(${sql.join(
    [...new Set(sources)].map((source) =>
      source === "none"
        ? sql`NOT ${adTouchBeforeOrder(order, null)}`
        : adTouchBeforeOrder(order, source),
    ),
    sql` OR `,
  )})`
