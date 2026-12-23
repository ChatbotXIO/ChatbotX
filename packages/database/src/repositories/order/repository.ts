import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  gte,
  inArray,
  lte,
  ne,
  relationsFilterToSQL,
  sql,
} from "@chatbotx.io/database/client"
import type {
  FulfillmentStatus,
  OrderAdSource,
  OrderSource,
  OrderStatus,
  PaymentStatus,
} from "@chatbotx.io/database/partials"
import {
  orderItemModel,
  orderModel,
  orderStatusHistoryModel,
} from "@chatbotx.io/database/schema"
import {
  likeContains,
  parseOrderByAsObject,
  parsePagination,
} from "@chatbotx.io/database/utils"
import { createId } from "@chatbotx.io/utils"
import { orderAdSourceWhere } from "../../queries/order-ad-source"

export type OrderListInput = {
  workspaceId: string
  status?: OrderStatus[] | null
  source?: OrderSource[] | null
  paymentStatus?: PaymentStatus[] | null
  fulfillmentStatus?: FulfillmentStatus[] | null
  contactId?: string | null
  /** Inclusive lower bound on `createdAt`. */
  from?: Date | null
  /** Exclusive upper bound on `createdAt`. */
  to?: Date | null
  /**
   * An order number (ours, or Shopify's name such as `#1004`), or part of the
   * customer's name, phone or email.
   */
  keyword?: string | null
  /** Orders whose customer came from one of these ads (any of them). */
  adSource?: OrderAdSource[] | null
  page?: number
  perPage?: number
  sort?: { id: string; desc: boolean }[] | null
}

export type OrderInsertValues = Omit<
  typeof orderModel.$inferInsert,
  "id" | "createdAt" | "updatedAt"
>
export type OrderItemInsertValues = Omit<
  typeof orderItemModel.$inferInsert,
  "id" | "orderId" | "workspaceId" | "createdAt" | "updatedAt"
>
export type OrderHistoryInsertValues = Omit<
  typeof orderStatusHistoryModel.$inferInsert,
  "id" | "createdAt" | "updatedAt"
>
export type OrderUpdateValues = Partial<
  Omit<OrderInsertValues, "workspaceId" | "number" | "source">
>

const ORDER_NUMBER_PATTERN = /^#?(\d{1,15})$/

type OrderListWhere = NonNullable<
  NonNullable<Parameters<typeof db.query.orderModel.findMany>[0]>["where"]
>

const buildListWhere = (input: OrderListInput): OrderListWhere => {
  const keyword = input.keyword?.trim()
  const numberMatch = keyword ? ORDER_NUMBER_PATTERN.exec(keyword) : null
  const createdAt =
    input.from || input.to
      ? {
          ...(input.from ? { gte: input.from } : {}),
          ...(input.to ? { lt: input.to } : {}),
        }
      : undefined
  return {
    workspaceId: input.workspaceId,
    status: input.status?.length ? { in: input.status } : undefined,
    source: input.source?.length ? { in: input.source } : undefined,
    paymentStatus: input.paymentStatus?.length
      ? { in: input.paymentStatus }
      : undefined,
    fulfillmentStatus: input.fulfillmentStatus?.length
      ? { in: input.fulfillmentStatus }
      : undefined,
    contactId: input.contactId ?? undefined,
    createdAt,
    ...(input.adSource?.length
      ? {
          RAW: (order) => orderAdSourceWhere(order, input.adSource ?? []),
        }
      : {}),
    ...(keyword
      ? {
          OR: [
            ...(numberMatch ? [{ number: Number(numberMatch[1]) }] : []),
            { externalName: keyword },
            { customerName: { ilike: likeContains(keyword) } },
            { customerPhone: { ilike: likeContains(keyword) } },
            { customerEmail: { ilike: likeContains(keyword) } },
          ],
        }
      : {}),
  }
}

export const orderRepository = {
  async list(input: OrderListInput, tx: DatabaseClient = db) {
    const where = buildListWhere(input)
    const pagination = parsePagination(input)
    const orderBy = parseOrderByAsObject(orderModel, input)

    const [rows, total] = await Promise.all([
      tx.query.orderModel.findMany({
        where,
        with: { items: { columns: { quantity: true } } },
        orderBy: Object.keys(orderBy).length > 0 ? orderBy : { number: "desc" },
        ...pagination,
      }),
      tx.$count(
        orderModel,
        // The same filter, `RAW` included: it is handed the table either way.
        relationsFilterToSQL(
          orderModel,
          where as Parameters<typeof relationsFilterToSQL>[1],
        ),
      ),
    ])

    return {
      data: rows.map(({ items, ...order }) => ({
        ...order,
        itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
      })),
      pageCount: pagination?.limit ? Math.ceil(total / pagination.limit) : 1,
    }
  },

  async findDetail(
    input: { workspaceId: string; orderId: string },
    tx: DatabaseClient = db,
  ) {
    return await tx.query.orderModel.findFirst({
      where: { id: input.orderId, workspaceId: input.workspaceId },
      with: {
        items: { orderBy: { id: "asc" } },
        history: {
          orderBy: { createdAt: "asc", id: "asc" },
          with: { actorUser: { columns: { id: true, name: true } } },
        },
        payments: { orderBy: { createdAt: "desc", id: "desc" } },
      },
    })
  },

  /** An order by its workspace number with its lines; the number is what a seller reads and types. */
  async findByNumber(
    input: { workspaceId: string; number: number },
    tx: DatabaseClient = db,
  ) {
    return await tx.query.orderModel.findFirst({
      where: { workspaceId: input.workspaceId, number: input.number },
      with: { items: { orderBy: { id: "asc" } } },
    })
  },

  /** The id of the order with this number in the workspace, or null (no lines read). */
  async findIdByNumber(
    input: { workspaceId: string; number: number },
    tx: DatabaseClient = db,
  ): Promise<string | null> {
    const order = await tx.query.orderModel.findFirst({
      where: { workspaceId: input.workspaceId, number: input.number },
      columns: { id: true },
    })
    return order?.id ?? null
  },

  /** `findByNumber` for many numbers in one query, with their lines and status history. */
  async findManyByNumbers(
    input: { workspaceId: string; numbers: number[] },
    tx: DatabaseClient = db,
  ) {
    if (input.numbers.length === 0) {
      return []
    }
    return await tx.query.orderModel.findMany({
      where: { workspaceId: input.workspaceId, number: { in: input.numbers } },
      with: {
        items: { orderBy: { id: "asc" } },
        // Newest first: the time an occurrence last happened is the first row per status.
        history: { orderBy: { createdAt: "desc" } },
      },
    })
  },

  /**
   * Marks an online order paid, only while it is still unpaid and not
   * cancelled: of two payments landing at once only one wins, and a payment
   * for a cancelled order changes nothing (it is refunded instead).
   */
  async markPaid(
    input: { workspaceId: string; orderId: string; paidAt: Date },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(orderModel)
      .set({
        paymentStatus: "paid",
        paidAt: input.paidAt,
        paymentExpiresAt: null,
      })
      .where(
        and(
          eq(orderModel.id, input.orderId),
          eq(orderModel.workspaceId, input.workspaceId),
          eq(orderModel.paymentStatus, "unpaid"),
          ne(orderModel.status, "cancelled"),
        ),
      )
      .returning()
    return row
  },

  async find(
    input: { workspaceId: string; orderId: string },
    tx: DatabaseClient = db,
  ) {
    return await tx.query.orderModel.findFirst({
      where: { id: input.orderId, workspaceId: input.workspaceId },
    })
  },

  /**
   * When the order was created, as a `Date` and as exact timestamptz text
   * (microseconds kept). Unlocked: an order's creation time never changes.
   */
  async findCreatedAt(
    input: { workspaceId: string; orderId: string },
    tx: DatabaseClient = db,
  ): Promise<{ createdAt: Date; createdAtText: string } | null> {
    const [row] = await tx
      .select({
        createdAt: orderModel.createdAt,
        createdAtText: sql<string>`${orderModel.createdAt}::text`,
      })
      .from(orderModel)
      .where(
        and(
          eq(orderModel.workspaceId, input.workspaceId),
          eq(orderModel.id, input.orderId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /**
   * Locks the order until the transaction ends, so a status move and a
   * delete of the same order run one after the other and each reads the
   * status the other left.
   */
  async findForUpdate(
    input: { workspaceId: string; orderId: string },
    tx: DatabaseClient,
  ) {
    const [row] = await tx
      .select()
      .from(orderModel)
      .where(
        and(
          eq(orderModel.id, input.orderId),
          eq(orderModel.workspaceId, input.workspaceId),
        ),
      )
      .for("update")
    return row
  },

  /** A mirrored Shopify order, locked until the transaction ends. */
  /** A mirrored order by the external store's id; no lock. */
  async findByExternalId(
    input: { workspaceId: string; externalId: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select({ id: orderModel.id, status: orderModel.status })
      .from(orderModel)
      .where(
        and(
          eq(orderModel.workspaceId, input.workspaceId),
          eq(orderModel.externalId, input.externalId),
        ),
      )
      .limit(1)
    return row
  },

  async findByExternalIdForUpdate(
    input: { workspaceId: string; externalId: string },
    tx: DatabaseClient,
  ) {
    const [row] = await tx
      .select()
      .from(orderModel)
      .where(
        and(
          eq(orderModel.workspaceId, input.workspaceId),
          eq(orderModel.externalId, input.externalId),
        ),
      )
      .for("update")
    return row
  },

  async update(
    input: { workspaceId: string; orderId: string; values: OrderUpdateValues },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(orderModel)
      .set({ ...input.values, updatedAt: new Date() })
      .where(
        and(
          eq(orderModel.id, input.orderId),
          eq(orderModel.workspaceId, input.workspaceId),
        ),
      )
      .returning()
    return row
  },

  /** Drops an order's lines, so a mirrored order can write them again. */
  async deleteItems(
    input: { workspaceId: string; orderId: string },
    tx: DatabaseClient = db,
  ) {
    await tx
      .delete(orderItemModel)
      .where(
        and(
          eq(orderItemModel.orderId, input.orderId),
          eq(orderItemModel.workspaceId, input.workspaceId),
        ),
      )
  },

  async insert(values: OrderInsertValues, tx: DatabaseClient = db) {
    const [row] = await tx
      .insert(orderModel)
      .values({ id: createId(), ...values })
      .returning()
    return row
  },

  /**
   * Ids of a contact's orders created in `[from, to]`, ascending, after `afterId`.
   * The contact's orders are read by `Order_contactId_idx`; a contact has few.
   */
  async listIdsByContactCreatedBetween(
    input: {
      workspaceId: string
      contactId: string
      from: Date
      to: Date
      afterId?: string
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const rows = await tx
      .select({ id: orderModel.id })
      .from(orderModel)
      .where(
        and(
          eq(orderModel.workspaceId, input.workspaceId),
          eq(orderModel.contactId, input.contactId),
          gte(orderModel.createdAt, input.from),
          lte(orderModel.createdAt, input.to),
          input.afterId ? gt(orderModel.id, input.afterId) : undefined,
        ),
      )
      .orderBy(asc(orderModel.id))
      .limit(input.limit)
    return rows.map((row) => row.id)
  },

  /** Deletes the order; its lines and history go with it (cascade). */
  async delete(
    input: { workspaceId: string; orderId: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .delete(orderModel)
      .where(
        and(
          eq(orderModel.id, input.orderId),
          eq(orderModel.workspaceId, input.workspaceId),
        ),
      )
      .returning()
    return row
  },

  async insertItems(
    input: {
      workspaceId: string
      orderId: string
      items: OrderItemInsertValues[]
    },
    tx: DatabaseClient = db,
  ) {
    if (input.items.length === 0) {
      return []
    }
    return await tx
      .insert(orderItemModel)
      .values(
        input.items.map((item) => ({
          id: createId(),
          orderId: input.orderId,
          workspaceId: input.workspaceId,
          ...item,
        })),
      )
      .returning()
  },

  async insertHistory(
    values: OrderHistoryInsertValues,
    tx: DatabaseClient = db,
  ) {
    await tx
      .insert(orderStatusHistoryModel)
      .values({ id: createId(), ...values })
  },

  /**
   * Moves the order to `to` only while it is still in one of `from`. Two
   * members clicking different buttons at once cannot both win: the second
   * update matches no row and gets `undefined`.
   */
  async transitionStatus(
    input: {
      workspaceId: string
      orderId: string
      from: OrderStatus[]
      to: OrderStatus
      values?: OrderUpdateValues
    },
    tx: DatabaseClient = db,
  ) {
    if (input.from.length === 0) {
      return
    }
    const [row] = await tx
      .update(orderModel)
      .set({ ...input.values, status: input.to })
      .where(
        and(
          eq(orderModel.id, input.orderId),
          eq(orderModel.workspaceId, input.workspaceId),
          inArray(orderModel.status, input.from),
        ),
      )
      .returning()
    return row
  },

  /** The customer's rating of their own order. */
  async setRating(
    input: {
      workspaceId: string
      orderId: string
      rating: number
      ratingComment: string | null
    },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .update(orderModel)
      .set({ rating: input.rating, ratingComment: input.ratingComment })
      .where(
        and(
          eq(orderModel.id, input.orderId),
          eq(orderModel.workspaceId, input.workspaceId),
        ),
      )
      .returning()
    return row
  },

  async listItems(
    input: { workspaceId: string; orderId: string },
    tx: DatabaseClient = db,
  ) {
    return await tx
      .select()
      .from(orderItemModel)
      .where(
        and(
          eq(orderItemModel.orderId, input.orderId),
          eq(orderItemModel.workspaceId, input.workspaceId),
        ),
      )
  },
}
