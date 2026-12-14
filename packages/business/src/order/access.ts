import { orderRepository } from "@chatbotx.io/database/repositories"
import type { OrderModel } from "@chatbotx.io/database/types"
import { type ContactAccessScope, contactService } from "../contact/service"
import { ChatbotXException, notFoundException } from "../errors"

/**
 * Which orders a caller may read and change, passed to `orderService` as
 * plain data (see `orderScopeForCaller` in the builder):
 * - `all`: a workspace API token, or a member with the `ecommerce` permission.
 * - `contacts`: an Inbox member without it, only the orders of contacts they
 *   may see (`contactAccess`, as for contacts); an order with no contact is
 *   out of reach. Workspace-wide actions (delete, list, export) need `all`.
 * `canViewEmailAndPhone` false hides the customer's email and phone.
 */
export type OrderAccessScope =
  | { kind: "all"; canViewEmailAndPhone: boolean }
  | {
      kind: "contacts"
      contactAccess: ContactAccessScope
      canViewEmailAndPhone: boolean
    }

/** Every order, nothing hidden: workers, webhooks and workspace API tokens. */
export const ALL_ORDERS: OrderAccessScope = {
  kind: "all",
  canViewEmailAndPhone: true,
}

const ORDER_NOT_FOUND = "Order does not exist."

/**
 * Proves the scope reaches the contact. Anything else is the 404 a missing
 * order gets, so an order outside the scope is never confirmed to exist.
 */
export const assertContactInOrderScope = async (input: {
  workspaceId: string
  contactId: string | null
  scope: OrderAccessScope
}): Promise<void> => {
  if (input.scope.kind === "all") {
    return
  }
  if (!input.contactId) {
    throw notFoundException(ORDER_NOT_FOUND)
  }
  const contact = await contactService.findById({
    workspaceId: input.workspaceId,
    id: input.contactId,
    accessScope: input.scope.contactAccess,
  })
  if (!contact) {
    throw notFoundException(ORDER_NOT_FOUND)
  }
}

/** The order, when the scope reaches it; otherwise the 404 a missing order gets. */
export const findOrderInScope = async (input: {
  workspaceId: string
  orderId: string
  scope: OrderAccessScope
}): Promise<OrderModel> => {
  const order = await orderRepository.find(input)
  if (!order) {
    throw notFoundException(ORDER_NOT_FOUND)
  }
  await assertContactInOrderScope({
    workspaceId: input.workspaceId,
    contactId: order.contactId,
    scope: input.scope,
  })
  return order
}

/** A workspace-wide order action (delete, list, export) needs every order: the `ecommerce` permission. */
export const assertAllOrdersScope = (scope: OrderAccessScope): void => {
  if (scope.kind !== "all") {
    throw new ChatbotXException(
      "This needs the Ecommerce permission.",
      "permissionRequired",
      403,
    )
  }
}

/** The customer's email and phone, hidden from a caller who may not see them. */
export const maskOrderForScope = <
  TOrder extends { customerEmail: string | null; customerPhone: string | null },
>(
  scope: OrderAccessScope,
  order: TOrder,
): TOrder =>
  scope.canViewEmailAndPhone
    ? order
    : { ...order, customerEmail: null, customerPhone: null }
